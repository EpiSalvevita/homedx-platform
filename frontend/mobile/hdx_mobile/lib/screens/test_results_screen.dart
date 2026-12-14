import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../models/user_test_result.dart';
import '../core/api_service.dart';
import '../services/test_service.dart';
import '../widgets/figma_ui.dart';
import '../widgets/web/adaptive_screen.dart';
import '../widgets/test_result_badge.dart';
import '../l10n/l10n_ext.dart';

class TestResultsScreen extends StatefulWidget {
  const TestResultsScreen({super.key});

  @override
  State<TestResultsScreen> createState() => _TestResultsScreenState();
}

class _TestResultsScreenState extends State<TestResultsScreen> {
  /// Start loading the next page when this close to the end of the list.
  static const double _loadMoreThreshold = 400;

  final ScrollController _scrollController = ScrollController();
  bool _isLoading = true;
  bool _isLoadingMore = false;
  /// Error flags only: the UI shows localized text, never the exception
  /// message (which can contain the server URL).
  bool _error = false;
  bool _loadMoreError = false;
  String? _nextCursor;
  List<UserTestResult> _results = const [];

  /// Bumped on every full reload so a late page from an older load is dropped.
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    _loadResults();
  }

  @override
  void dispose() {
    _scrollController.dispose();
    super.dispose();
  }

  TestService get _testService =>
      TestService(Provider.of<ApiService>(context, listen: false));

  void _onScroll() {
    if (!_scrollController.hasClients) return;
    if (_scrollController.position.extentAfter < _loadMoreThreshold) {
      _loadMore();
    }
  }

  /// Loads the first page (initial load and pull-to-refresh).
  Future<void> _loadResults() async {
    if (!mounted) return;
    final generation = ++_generation;
    setState(() {
      _isLoading = true;
      _isLoadingMore = false;
      _error = false;
      _loadMoreError = false;
    });

    try {
      final page = await _testService.getTestHistoryPage();
      if (!mounted || generation != _generation) return;
      setState(() {
        _results = page.items;
        _nextCursor = page.nextCursor;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _error = true;
        _results = const [];
        _nextCursor = null;
        _isLoading = false;
      });
    }
  }

  /// Appends the next page; no-op while loading or on the last page.
  Future<void> _loadMore() async {
    final cursor = _nextCursor;
    if (cursor == null || _isLoading || _isLoadingMore || _loadMoreError) return;
    final generation = _generation;
    setState(() => _isLoadingMore = true);
    try {
      final page = await _testService.getTestHistoryPage(cursor: cursor);
      if (!mounted || generation != _generation) return;
      setState(() {
        // De-duplicate by id: a row must never be listed twice.
        final seen = {for (final r in _results) r.id};
        _results = [..._results, ...page.items.where((r) => seen.add(r.id))];
        _nextCursor = page.nextCursor;
        _isLoadingMore = false;
      });
    } catch (_) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loadMoreError = true;
        _isLoadingMore = false;
      });
    }
  }

  void _retryLoadMore() {
    setState(() => _loadMoreError = false);
    _loadMore();
  }

  void _openResultDetail(UserTestResult item) {
    context.push(
      '/results/detail',
      extra: item,
    );
  }

  Widget _buildFooter(BuildContext context) {
    if (_isLoadingMore) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(16),
          child: CircularProgressIndicator(key: Key('results-load-more-progress')),
        ),
      );
    }
    if (_loadMoreError) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 16),
        child: Column(
          children: [
            Text(
              context.l10n.testResultsLoadMoreError,
              textAlign: TextAlign.center,
              style: FigmaUi.rubik(fontSize: 15, color: AppTheme.textColorSecondary),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: _retryLoadMore,
              child: Text(context.l10n.retry),
            ),
          ],
        ),
      );
    }
    if (_nextCursor != null) {
      // Fallback when the list is too short to scroll, and for assistive tech.
      return Center(
        child: TextButton(
          onPressed: _loadMore,
          child: Text(context.l10n.testResultsLoadMore),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 16),
      child: Text(
        context.l10n.testResultsEndOfList,
        textAlign: TextAlign.center,
        style: FigmaUi.rubik(fontSize: 14, color: AppTheme.textColorSecondary),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AdaptiveScreen(
      title: context.l10n.testResultsTitle,
      showWebHeader: false,
      showBackOnMobile: false,
      onBack: () => context.go('/home'),
      body: RefreshIndicator(
        onRefresh: _loadResults,
        child: ListView(
          controller: _scrollController,
          padding: EdgeInsets.fromLTRB(
            kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
            kIsWeb ? 24 : AppTheme.screenHorizontalPadding,
            kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
            24,
          ),
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            Align(
              alignment: Alignment.topCenter,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 800),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      context.l10n.testTapForDetails,
                      style: FigmaUi.bodyLight(
                        fontSize: 17,
                        color: AppTheme.textColorSecondary,
                      ),
                    ),
                    const SizedBox(height: 24),
                    if (_isLoading)
                      const Center(
                        child: Padding(
                          padding: EdgeInsets.all(32),
                          child: CircularProgressIndicator(),
                        ),
                      )
                    else if (_error)
                      FigmaEmptyState(
                        icon: Icons.error_outline,
                        title: context.l10n.testResultsLoadError,
                        message: context.l10n.checkConnectionRetry,
                        actionLabel: context.l10n.retry,
                        onAction: _loadResults,
                      )
                    else if (_results.isEmpty)
                      FigmaEmptyState(
                        icon: Icons.assignment_outlined,
                        title: context.l10n.testNoResultsYet,
                        message: kIsWeb
                            ? context.l10n.testResultsWebHint
                            : context.l10n.testStartToSeeResults,
                      )
                    else ...[
                      ..._results.map(
                        (item) => Padding(
                          padding: const EdgeInsets.only(bottom: AppTheme.testResultCardSpacing),
                          child: _ResultCard(
                            item: item,
                            onTap: () => _openResultDetail(item),
                          ),
                        ),
                      ),
                      _buildFooter(context),
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ResultCard extends StatelessWidget {
  final UserTestResult item;
  final VoidCallback onTap;

  const _ResultCard({required this.item, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final dateTime = item.testDate;
    final dateStr = dateTime != null
        ? '${dateTime.day.toString().padLeft(2, '0')}.${dateTime.month.toString().padLeft(2, '0')}.${dateTime.year}'
        : '';
    final timeStr = dateTime != null
        ? '${dateTime.hour.toString().padLeft(2, '0')}:${dateTime.minute.toString().padLeft(2, '0')}'
        : '';

    final kind = item.resultKind;

    // Hug content: fixed testResultCardHeight (136) is 1px short once date row +
    // divider + 22px padding are laid out (common yellow/black overflow stripe).
    return NeumorphicRaisedCard(
      onTap: onTap,
      height: null,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: AppTheme.background,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(
                  TestResultBadge.iconForKind(kind),
                  color: TestResultBadge.iconColorForKind(kind),
                  size: 26,
                ),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Text(
                  item.displayTestName(context.l10n),
                  style: FigmaUi.rubik(
                    fontSize: 18,
                    fontWeight: FontWeight.w500,
                    color: AppTheme.textColor,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              TestResultBadge(result: item, showIcon: false),
              const SizedBox(width: 8),
              const Icon(
                Icons.arrow_forward_ios,
                size: 18,
                color: AppTheme.textColorSecondary,
              ),
            ],
          ),
          if (dateStr.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 14),
              child: Divider(height: 1, color: Color(0x1A142543)),
            ),
            Row(
              children: [
                Text(
                  dateStr,
                  style: FigmaUi.rubik(
                    fontSize: 15,
                    fontWeight: FontWeight.w400,
                    color: AppTheme.textColorSecondary,
                  ),
                ),
                const Spacer(),
                Text(
                  timeStr,
                  style: FigmaUi.rubik(
                    fontSize: 15,
                    fontWeight: FontWeight.w400,
                    color: AppTheme.textColorSecondary,
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
