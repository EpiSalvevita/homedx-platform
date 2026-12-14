import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'dart:developer' as developer;
import '../config/app_theme.dart';
import '../features/cube/cube_service.dart';
import '../core/constants.dart';
import '../utils/cube_test_config_assets.dart';
import '../widgets/neumorphic.dart';
import '../widgets/demo_no_incubation_banner.dart';
import '../widgets/responsive_layout.dart';
import '../l10n/l10n_ext.dart';

/// Full-screen step-by-step measurement progress.
///
/// Shows the Cube SDK lifecycle phases with clear, large visuals:
///   1. Place white cassette
///   2. Place test cassette
///   3. Timer countdown
///   4. Evaluation
///   5. Reading results
class TestProgressScreen extends StatefulWidget {
  final CubeService cubeService;
  final String testTypeId;
  final String testTypeName;

  /// Forwarded to [CubeService.runTestAndSubmit]. Defaults to true so the
  /// Cube SDK runs the standardized incubation timer baked into the cassette
  /// test configuration.
  final bool useTimer;

  /// When non-null, Cube evaluation uses this file (e.g. picked `.config` / `.bin`)
  /// instead of the cassette RFID calibration — same as the vendor app’s
  /// “Datei” / `OpenDocument` path.
  final String? cubeConfigAbsolutePath;

  /// Android `content://` or `file://` when the picker exposes a Uri rather than a path.
  final String? cubeConfigUri;
  final String? rapidTestId;

  const TestProgressScreen({
    super.key,
    required this.cubeService,
    required this.testTypeId,
    required this.testTypeName,
    this.rapidTestId,
    this.useTimer = true,
    this.cubeConfigAbsolutePath,
    this.cubeConfigUri,
  });

  @override
  State<TestProgressScreen> createState() => _TestProgressScreenState();
}

class _TestProgressScreenState extends State<TestProgressScreen>
    with SingleTickerProviderStateMixin {
  CubeMeasureStep _currentStep = CubeMeasureStep.starting;
  String? _currentLabel;
  int? _secondsLeft;
  String? _errorMessage;

  late AnimationController _pulseController;

  @override
  void initState() {
    super.initState();
    widget.cubeService.startListening();
    if (kDebugMode) {
      debugPrint('TestProgressScreen: Cube EventChannel listen ensured');
    }
    _pulseController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1200),
    )..repeat(reverse: true);

    _startMeasurement();
  }

  @override
  void dispose() {
    _pulseController.dispose();
    super.dispose();
  }

  Future<void> _leaveToHome() async {
    final leave = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(context.l10n.btCancelTestTitle),
        content: Text(
          context.l10n.testLeaveConfirm,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(context.l10n.btContinue),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(context.l10n.btGoToHome),
          ),
        ],
      ),
    );
    if (leave == true && mounted) {
      context.go('/home');
    }
  }

  Future<void> _startMeasurement() async {
    final hasPickedFile = (widget.cubeConfigAbsolutePath != null &&
            widget.cubeConfigAbsolutePath!.trim().isNotEmpty) ||
        (widget.cubeConfigUri != null &&
            widget.cubeConfigUri!.trim().isNotEmpty);
    final configAssetName = hasPickedFile
        ? null
        : cubeConfigAssetBasenameForTestType(widget.testTypeId);

    developer.log(
      'TestProgress: runTestAndSubmit testTypeId=${widget.testTypeId} useTimer=${widget.useTimer} '
      'asset=$configAssetName path=${widget.cubeConfigAbsolutePath} uri=${widget.cubeConfigUri}',
      name: 'HDX_CUBE',
    );

    final result = await widget.cubeService.runTestAndSubmit(
      testTypeId: widget.testTypeId,
      rapidTestId: widget.rapidTestId,
      useTimer: widget.useTimer,
      configAssetName: configAssetName,
      configAbsolutePath: widget.cubeConfigAbsolutePath,
      configUri: widget.cubeConfigUri,
      onStep: (update) {
        if (AppConstants.cubeVerboseLogging) {
          developer.log(
            'TestProgress: onStep step=${update.step.name} label="${update.label}" '
            'secs=${update.secondsLeft} test=${widget.testTypeId}',
            name: 'HDX_CUBE',
          );
        }
        if (!mounted) return;
        setState(() {
          _currentStep = update.step;
          _currentLabel = update.label;
          _secondsLeft = update.secondsLeft;
        });
      },
    );

    if (!mounted) return;

    developer.log(
      'TestProgress: runTestAndSubmit finished success=${result.success} error=${result.error} testId=${result.testId}',
      name: 'HDX_CUBE',
    );

    if (result.success) {
      final rapidTestId = widget.rapidTestId ?? result.testId ?? '';
      final query = Uri(queryParameters: {
        'testTypeName': widget.testTypeName,
        'rapidTestId': rapidTestId,
        if (result.result != null) 'cubeResult': result.result!,
      }).query;
      context.pushReplacement(
        '/tests/${widget.testTypeId}/submission?$query',
      );
    } else {
      setState(() {
        _errorMessage = result.error ?? context.l10n.testUnknownError;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _leaveToHome();
      },
      child: Scaffold(
      appBar: AppBar(
        title: Text(widget.testTypeName),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: _leaveToHome,
        ),
      ),
      body: SafeArea(
        child: DemoNoIncubationBanner.above(
          force: !widget.useTimer,
          NativeContentWidth(
            child: _errorMessage != null ? _buildError(theme) : _buildProgress(theme),
          ),
        ),
      ),
    ),
    );
  }

  Widget _buildError(ThemeData theme) {
    // Scrolls when the SDK error text or the font scale is large (e.g. tablet
    // landscape); the min height keeps it centred otherwise.
    return LayoutBuilder(
      builder: (context, constraints) => SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            minHeight: (constraints.maxHeight - 48).clamp(0.0, double.infinity),
          ),
          child: _buildErrorContent(theme),
        ),
      ),
    );
  }

  Widget _buildErrorContent(ThemeData theme) {
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        NeumorphicContainer(
          padding: const EdgeInsets.all(24),
          child: Icon(Icons.error_outline, size: 80, color: AppTheme.errorColor),
        ),
        const SizedBox(height: 32),
        Text(
          context.l10n.testMeasurementFailed,
          style: theme.textTheme.displaySmall?.copyWith(
            fontWeight: FontWeight.bold,
            color: AppTheme.textColor,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 16),
        Text(
          _errorMessage!,
          textAlign: TextAlign.center,
          style: theme.textTheme.bodyLarge?.copyWith(
            color: AppTheme.textColorSecondary,
            height: 1.4,
          ),
        ),
        const SizedBox(height: 40),
        NeumorphicButton(
          isPrimary: true,
          onPressed: () {
            setState(() {
              _errorMessage = null;
              _currentStep = CubeMeasureStep.starting;
              _currentLabel = null;
              _secondsLeft = null;
            });
            _startMeasurement();
          },
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.refresh, color: Colors.white),
              SizedBox(width: 12),
              Text(context.l10n.retry),
            ],
          ),
        ),
        const SizedBox(height: 16),
        NeumorphicButton(
          onPressed: () => context.go('/home'),
          child: Text(context.l10n.testBackToStart),
        ),
      ],
    );
  }

  Widget _buildProgress(ThemeData theme) {
    const padding = EdgeInsets.symmetric(horizontal: 24, vertical: 16);
    // Landscape (tablets only; phones are portrait-locked): the card and the
    // step list scroll together instead of squeezing the list under the card.
    if (!kIsWeb && MediaQuery.orientationOf(context) == Orientation.landscape) {
      return SingleChildScrollView(
        padding: padding,
        child: Column(
          children: [
            const SizedBox(height: 16),
            _buildActiveStepCard(theme),
            const SizedBox(height: 32),
            _buildStepsList(theme, shrinkWrap: true),
          ],
        ),
      );
    }
    return Padding(
      padding: padding,
      child: Column(
        children: [
          const SizedBox(height: 16),
          _buildActiveStepCard(theme),
          const SizedBox(height: 32),
          Expanded(child: _buildStepsList(theme)),
        ],
      ),
    );
  }

  Widget _buildActiveStepCard(ThemeData theme) {
    final icon = _iconForStep(_currentStep);
    final color = _colorForStep(_currentStep);
    final showTimer =
        _currentStep == CubeMeasureStep.timerRunning && _secondsLeft != null;

    return NeumorphicContainer(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 32),
      child: Column(
        children: [
          AnimatedBuilder(
            animation: _pulseController,
            builder: (context, child) {
              final scale = 1.0 + _pulseController.value * 0.08;
              return Transform.scale(scale: scale, child: child);
            },
            child: Container(
              width: 96,
              height: 96,
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                shape: BoxShape.circle,
              ),
              child: Icon(icon, size: 48, color: color),
            ),
          ),
          const SizedBox(height: 24),
          Text(
            _activeHeading,
            textAlign: TextAlign.center,
            style: theme.textTheme.titleLarge?.copyWith(
              fontWeight: FontWeight.bold,
              color: AppTheme.textColor,
              height: 1.3,
            ),
          ),
          if (showTimer) ...[
            const SizedBox(height: 16),
            _buildTimerDisplay(theme),
          ],
        ],
      ),
    );
  }

  /// Cube SDK labels already include remaining time; the card shows that
  /// once via [_buildTimerDisplay], so the heading stays a static title.
  String get _activeHeading {
    if (_currentStep == CubeMeasureStep.timerRunning) {
      return context.l10n.testIncubationTime;
    }
    return _currentLabel ?? context.l10n.testPreparing;
  }

  Widget _buildTimerDisplay(ThemeData theme) {
    final secs = _secondsLeft ?? 0;
    final mins = secs ~/ 60;
    final rem = secs % 60;
    final timeStr = '${mins.toString().padLeft(2, '0')}:${rem.toString().padLeft(2, '0')}';

    return Column(
      children: [
        Text(
          timeStr,
          style: theme.textTheme.displayLarge?.copyWith(
            fontWeight: FontWeight.bold,
            color: AppTheme.primaryColor,
            fontSize: 56,
            fontFeatures: [const FontFeature.tabularFigures()],
          ),
        ),
        const SizedBox(height: 8),
        Text(
          context.l10n.testRemaining,
          style: theme.textTheme.bodyLarge?.copyWith(
            color: AppTheme.textColorSecondary,
          ),
        ),
      ],
    );
  }

  Widget _buildStepsList(ThemeData theme, {bool shrinkWrap = false}) {
    final steps = _allSteps;
    final currentIdx = steps.indexWhere((s) => s.step == _currentStep);

    return ListView.builder(
      shrinkWrap: shrinkWrap,
      physics: shrinkWrap ? const NeverScrollableScrollPhysics() : null,
      padding: shrinkWrap ? EdgeInsets.zero : null,
      itemCount: steps.length,
      itemBuilder: (context, index) {
        final s = steps[index];
        final isActive = index == currentIdx;
        final isCompleted = index < currentIdx;
        final isFuture = index > currentIdx;

        return Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: isCompleted
                      ? AppTheme.successColor
                      : isActive
                          ? AppTheme.primaryColor
                          : AppTheme.baseColor,
                  shape: BoxShape.circle,
                  border: isFuture
                      ? Border.all(color: AppTheme.darkShadow.withValues(alpha: 0.3), width: 2)
                      : null,
                ),
                child: Center(
                  child: isCompleted
                      ? const Icon(Icons.check, color: AppTheme.onMint, size: 22)
                      : Text(
                          '${index + 1}',
                          style: TextStyle(
                            color: isActive ? Colors.white : AppTheme.textColorSecondary,
                            fontWeight: FontWeight.bold,
                            fontSize: 16,
                          ),
                        ),
                ),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Text(
                  s.label,
                  style: theme.textTheme.bodyLarge?.copyWith(
                    color: isActive
                        ? AppTheme.textColor
                        : isFuture
                            ? AppTheme.textColorSecondary.withValues(alpha: 0.5)
                            : AppTheme.textColorSecondary,
                    fontWeight: isActive ? FontWeight.bold : FontWeight.normal,
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  IconData _iconForStep(CubeMeasureStep step) {
    switch (step) {
      case CubeMeasureStep.starting:
        return Icons.play_circle_outline;
      case CubeMeasureStep.placeWhite:
        return Icons.credit_card;
      case CubeMeasureStep.placeTest:
        return Icons.science;
      case CubeMeasureStep.timerRunning:
        return Icons.timer;
      case CubeMeasureStep.evaluating:
        return Icons.analytics;
      case CubeMeasureStep.readingResults:
        return Icons.downloading;
      case CubeMeasureStep.submitting:
        return Icons.cloud_upload;
      case CubeMeasureStep.done:
        return Icons.check_circle;
      case CubeMeasureStep.error:
        return Icons.error_outline;
    }
  }

  Color _colorForStep(CubeMeasureStep step) {
    switch (step) {
      case CubeMeasureStep.starting:
        return AppTheme.primaryColor;
      case CubeMeasureStep.placeWhite:
        return AppTheme.accentBlue;
      case CubeMeasureStep.placeTest:
        return AppTheme.navy;
      case CubeMeasureStep.timerRunning:
        return AppTheme.accentCoral;
      case CubeMeasureStep.evaluating:
        return AppTheme.primaryBlue;
      case CubeMeasureStep.readingResults:
        return AppTheme.accentMint;
      case CubeMeasureStep.submitting:
        return AppTheme.primaryColor;
      case CubeMeasureStep.done:
        return AppTheme.successColor;
      case CubeMeasureStep.error:
        return AppTheme.errorColor;
    }
  }

  List<_StepInfo> get _allSteps => [
        _StepInfo(step: CubeMeasureStep.placeWhite, label: context.l10n.testInsertWhiteCassette),
        _StepInfo(step: CubeMeasureStep.placeTest, label: context.l10n.testInsertTestCassette),
        _StepInfo(step: CubeMeasureStep.timerRunning, label: context.l10n.testIncubationTime),
        _StepInfo(step: CubeMeasureStep.evaluating, label: context.l10n.testEvaluating),
        _StepInfo(step: CubeMeasureStep.readingResults, label: context.l10n.testLoadingResults),
        _StepInfo(step: CubeMeasureStep.submitting, label: context.l10n.testSubmittingResults),
      ];
}

class _StepInfo {
  final CubeMeasureStep step;
  final String label;
  const _StepInfo({required this.step, required this.label});
}
