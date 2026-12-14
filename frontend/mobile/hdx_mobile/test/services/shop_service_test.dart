import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/models/product.dart';
import 'package:hdx_mobile/services/shop_service.dart';

/// Synthetic catalogue rows in the backend `get-product-list` shape.
Map<String, dynamic> _row({
  String id = 'test-strip-1',
  Object? priceCents = 2499,
  Object? price = 24.99,
  String? description = 'Synthetic description',
}) =>
    {
      'id': id,
      'sku': id,
      'name': 'Synthetic product $id',
      'description': description,
      'price': price,
      'priceCents': priceCents,
      'currency': 'EUR',
      'type': 'PHYSICAL',
      'category': 'TEST_STRIP',
      'imageUrl': '',
      'testTypeId': null,
      'metadata': {'packSize': 5},
    };

void main() {
  group('ShopService.parseProductList', () {
    test('parses backend products with prices from priceCents', () {
      final products = ShopService.parseProductList({
        'success': true,
        'products': [
          _row(),
          {
            ..._row(id: 'test-device-1', priceCents: 19999, price: 199.99),
            'category': 'TEST_DEVICE',
          },
        ],
      });

      expect(products, hasLength(2));
      expect(products[0].id, 'test-strip-1');
      expect(products[0].sku, 'test-strip-1');
      expect(products[0].price, 24.99);
      expect(products[0].category, ProductCategory.testStrip);
      expect(products[0].type, ProductType.physical);
      expect(products[0].metadata, {'packSize': 5});
      expect(products[1].price, 199.99);
      expect(products[1].category, ProductCategory.testDevice);
    });

    test('falls back to price when priceCents is absent and tolerates null description', () {
      final products = ShopService.parseProductList({
        'success': true,
        'products': [_row(priceCents: null, price: 19.99, description: null)],
      });
      expect(products.single.price, 19.99);
      expect(products.single.description, '');
    });

    test('skips malformed rows instead of failing the whole list', () {
      final products = ShopService.parseProductList({
        'success': true,
        'products': [
          _row(),
          {'id': 'broken'},
          'not a map',
        ],
      });
      expect(products.map((p) => p.id), ['test-strip-1']);
    });

    test('throws on an error response so the shop shows its error state', () {
      expect(
        () => ShopService.parseProductList({'success': false, 'error': 'Failed to load products'}),
        throwsA(isA<Exception>()),
      );
    });

    test('returns an empty list when products is missing', () {
      expect(ShopService.parseProductList({'success': true}), isEmpty);
    });
  });

  group('ShopService.getProducts', () {
    test('posts get-product-list with an empty body', () async {
      final uris = <Uri>[];
      final bodies = <Object?>[];
      final api = ApiService(
        baseUrl: 'http://test.invalid/api',
        client: MockClient((http.Request req) async {
          uris.add(req.url);
          bodies.add(jsonDecode(req.body));
          return http.Response(
            jsonEncode({
              'success': true,
              'products': [_row()],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }),
      );
      addTearDown(api.dispose);

      final products = await ShopService(api).getProducts();
      expect(uris.single.path, endsWith('/get-product-list'));
      expect(bodies.single, <String, dynamic>{});
      expect(products.single.name, 'Synthetic product test-strip-1');
    });
  });
}
