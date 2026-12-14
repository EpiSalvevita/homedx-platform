import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/screens/test_results_screen.dart';
import 'package:provider/provider.dart';

/// Serves synthetic get-test-history pages.
class _HistoryMockApi extends ApiService {
  _HistoryMockApi(this.pages) : super(baseUrl: 'http://mock');

  /// cursor (null = first page) -> response
  final Map<String?, Map<String, dynamic>> pages;
  final List<Map<String, dynamic>?> requests = [];
  final Set<String?> failOnce = {};

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint != '/get-test-history') return {'success': false};
    requests.add(body);
    final cursor = body?['cursor'] as String?;
    if (failOnce.remove(cursor)) {
      throw ApiException('Network error: offline. Check your connection and server URL: http://mock', 0);
    }
    return pages[cursor] ?? {'success': false, 'error': 'Invalid request'};
  }
}

Map<String, dynamic> _item(String id, {String? result, String status = 'COMPLETED'}) => {
      'id': id,
      'testTypeId': 'crp',
      'result': result,
      'status': status,
      'testDate': DateTime(2026, 6, 1, 10).millisecondsSinceEpoch,
      'resultData': const [],
    };

Map<String, dynamic> _page(List<Map<String, dynamic>> items, String? next) =>
    {'success': true, 'tests': items, 'nextCursor': next};

Future<void> _pump(WidgetTester tester, ApiService api) async {
  final router = GoRouter(
    initialLocation: '/results',
    routes: [
      GoRoute(path: '/results', builder: (_, _) => const TestResultsScreen()),
      GoRoute(path: '/home', builder: (_, _) => const Scaffold(body: Text('Home'))),
    ],
  );
  await tester.binding.setSurfaceSize(const Size(800, 1200));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(
    Provider<ApiService>.value(
      value: api,
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('first page requests limit 20 without cursor and shows labels unchanged', (tester) async {
    final api = _HistoryMockApi({
      null: _page([
        _item('a', result: 'POSITIVE'),
        _item('b', result: 'NEGATIVE'),
        _item('c', status: 'PENDING'),
        _item('d', result: 'INVALID'),
      ], null),
    });
    await _pump(tester, api);

    expect(api.requests.single, {'limit': 20});
    expect(find.text('Positiv'), findsOneWidget);
    expect(find.text('Negativ'), findsOneWidget);
    expect(find.text('Ausstehend'), findsOneWidget);
    expect(find.text('Ungültig'), findsOneWidget);
    expect(find.text('Alle Ergebnisse geladen'), findsOneWidget);
    expect(find.text('Weitere laden'), findsNothing);
  });

  testWidgets('load more appends the next page using the cursor', (tester) async {
    final api = _HistoryMockApi({
      null: _page([_item('a', result: 'POSITIVE')], 'cur-1'),
      'cur-1': _page([_item('b', result: 'NEGATIVE')], null),
    });
    await _pump(tester, api);

    expect(find.text('Negativ'), findsNothing);
    await tester.tap(find.text('Weitere laden'));
    await tester.pumpAndSettle();

    expect(api.requests.last, {'limit': 20, 'cursor': 'cur-1'});
    expect(find.text('Positiv'), findsOneWidget);
    expect(find.text('Negativ'), findsOneWidget);
    expect(find.text('Alle Ergebnisse geladen'), findsOneWidget);
  });

  testWidgets('scrolling near the end loads the next page (infinite scroll)', (tester) async {
    final first = List.generate(20, (i) => _item('p1-$i', result: 'NEGATIVE'));
    final api = _HistoryMockApi({
      null: _page(first, 'cur-1'),
      'cur-1': _page([_item('p2-0', result: 'POSITIVE')], null),
    });
    await _pump(tester, api);
    expect(api.requests, hasLength(1));

    await tester.drag(find.byType(Scrollable).first, const Offset(0, -6000));
    await tester.pumpAndSettle();

    expect(api.requests.last, {'limit': 20, 'cursor': 'cur-1'});
    await tester.scrollUntilVisible(find.text('Positiv'), 300);
    expect(find.text('Positiv'), findsOneWidget);
  });

  testWidgets('load-more failure shows an inline retry and keeps loaded items', (tester) async {
    final api = _HistoryMockApi({
      null: _page([_item('a', result: 'POSITIVE')], 'cur-1'),
      'cur-1': _page([_item('b', result: 'NEGATIVE')], null),
    })..failOnce.add('cur-1');
    await _pump(tester, api);

    await tester.tap(find.text('Weitere laden'));
    await tester.pumpAndSettle();
    expect(find.text('Weitere Ergebnisse konnten nicht geladen werden.'), findsOneWidget);
    expect(find.text('Positiv'), findsOneWidget);

    await tester.tap(find.text('Erneut versuchen'));
    await tester.pumpAndSettle();
    expect(find.text('Negativ'), findsOneWidget);
  });

  testWidgets('empty history shows the empty state', (tester) async {
    final api = _HistoryMockApi({null: _page([], null)});
    await _pump(tester, api);
    expect(find.text('Noch keine Testergebnisse'), findsOneWidget);
    expect(find.text('Alle Ergebnisse geladen'), findsNothing);
  });

  testWidgets('first-page error shows the error state; retry reloads', (tester) async {
    final api = _HistoryMockApi({null: _page([_item('a', result: 'NEGATIVE')], null)})
      ..failOnce.add(null);
    await _pump(tester, api);
    expect(find.text('Ergebnisse konnten nicht geladen werden'), findsOneWidget);
    expect(find.textContaining('http://mock'), findsNothing);

    await tester.tap(find.text('Erneut versuchen'));
    await tester.pumpAndSettle();
    expect(find.text('Negativ'), findsOneWidget);
  });

  testWidgets('pull-to-refresh reloads from the first page', (tester) async {
    final api = _HistoryMockApi({
      null: _page([_item('a', result: 'POSITIVE')], 'cur-1'),
      'cur-1': _page([_item('b', result: 'NEGATIVE')], null),
    });
    await _pump(tester, api);
    await tester.tap(find.text('Weitere laden'));
    await tester.pumpAndSettle();
    expect(find.text('Negativ'), findsOneWidget);

    api.pages[null] = _page([_item('z', status: 'PENDING')], null);
    await tester.fling(find.byType(Scrollable).first, const Offset(0, 600), 1000);
    await tester.pumpAndSettle();

    expect(api.requests.last, {'limit': 20});
    expect(find.text('Ausstehend'), findsOneWidget);
    expect(find.text('Negativ'), findsNothing);
    expect(find.text('Positiv'), findsNothing);
  });

  testWidgets('appending a page skips ids already listed', (tester) async {
    final api = _HistoryMockApi({
      null: _page([_item('a', result: 'POSITIVE'), _item('b', result: 'NEGATIVE')], 'cur-1'),
      'cur-1': _page([_item('b', result: 'NEGATIVE'), _item('c', result: 'INVALID')], null),
    });
    await _pump(tester, api);
    await tester.tap(find.text('Weitere laden'));
    await tester.pumpAndSettle();
    expect(find.text('Negativ'), findsOneWidget);
    expect(find.text('Positiv'), findsOneWidget);
    expect(find.text('Ungültig'), findsOneWidget);
  });

  testWidgets('a failed first page shows the error state, never sample data', (tester) async {
    final api = _HistoryMockApi({})..failOnce.add(null);
    await _pump(tester, api);
    expect(find.text('Ergebnisse konnten nicht geladen werden'), findsOneWidget);
    expect(find.text('Positiv'), findsNothing);
    expect(find.text('Negativ'), findsNothing);
  });
}
