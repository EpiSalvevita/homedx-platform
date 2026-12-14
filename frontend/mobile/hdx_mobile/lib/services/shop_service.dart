import '../core/api_service.dart';
import '../models/product.dart';

/// Shop catalogue from the backend (`get-product-list`). Prices shown here are
/// display-only; the server prices every order from its own catalogue.
class ShopService {
  final ApiService _api;

  ShopService(this._api);

  Future<List<Product>> getProducts() async {
    final response = await _api.post('get-product-list', body: {});
    return parseProductList(response);
  }

  /// Parses a `get-product-list` response. Throws on `success != true`.
  /// Malformed entries are skipped so one bad row does not hide the shop.
  static List<Product> parseProductList(Map<String, dynamic> response) {
    if (response['success'] != true) {
      throw Exception(response['error']?.toString() ?? 'Failed to load products');
    }
    final raw = response['products'];
    if (raw is! List) return const [];
    final products = <Product>[];
    for (final entry in raw.whereType<Map>()) {
      try {
        products.add(Product.fromJson(Map<String, dynamic>.from(entry)));
      } catch (_) {
        // Skip malformed product rows.
      }
    }
    return products;
  }
}
