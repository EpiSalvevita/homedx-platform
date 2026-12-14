import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:go_router/go_router.dart';
import '../l10n/l10n_ext.dart';
import '../config/app_theme.dart';
import '../core/api_service.dart';
import '../providers/auth_provider.dart';
import '../services/legal_versions_service.dart';
import '../utils/app_assets.dart';
import '../utils/medical_specializations.dart';
import '../utils/password_validation.dart';
import '../utils/registration_errors.dart';
import '../widgets/auth_ui.dart';
import '../widgets/figma_ui.dart';

class SignupScreen extends StatefulWidget {
  final bool isDoctor;

  const SignupScreen({super.key, this.isDoctor = false});

  @override
  State<SignupScreen> createState() => _SignupScreenState();
}

class _SignupScreenState extends State<SignupScreen> {
  final _formKey = GlobalKey<FormState>();
  final _firstNameController = TextEditingController();
  final _lastNameController = TextEditingController();
  final _emailController = TextEditingController();
  final _clinicAddressController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmPasswordController = TextEditingController();
  String? _specialization;
  String? _emailServerError;
  bool _obscurePassword = true;
  bool _obscureConfirmPassword = true;
  bool _autovalidate = false;

  // Consent: unchecked by default; submit stays disabled until both are checked.
  bool _acceptedTerms = false;
  bool _acceptedPrivacy = false;
  LegalVersions? _legalVersions;
  late final LegalVersionsService _legalVersionsService;

  bool get _consentGiven => _acceptedTerms && _acceptedPrivacy;

  @override
  void initState() {
    super.initState();
    _passwordController.addListener(_onPasswordChanged);
    _emailController.addListener(_onEmailChanged);
    _legalVersionsService = LegalVersionsService(context.read<ApiService>());
    _loadLegalVersions();
  }

  Future<LegalVersions?> _loadLegalVersions() async {
    final versions = await _legalVersionsService.fetch();
    if (mounted && versions != null) {
      setState(() => _legalVersions = versions);
    }
    return versions;
  }

  void _onPasswordChanged() {
    setState(() {});
    if (_autovalidate) _formKey.currentState?.validate();
  }

  void _onEmailChanged() {
    if (_emailServerError != null) {
      setState(() => _emailServerError = null);
      if (_autovalidate) _formKey.currentState?.validate();
    }
  }

  @override
  void dispose() {
    _passwordController.removeListener(_onPasswordChanged);
    _emailController.removeListener(_onEmailChanged);
    _firstNameController.dispose();
    _lastNameController.dispose();
    _emailController.dispose();
    _clinicAddressController.dispose();
    _passwordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> _handleSignup() async {
    if (!_consentGiven) return;
    setState(() => _autovalidate = true);
    if (!_formKey.currentState!.validate()) return;

    final messenger = ScaffoldMessenger.of(context);
    final l10n = context.l10n;
    // Versions come from the server; never send a version we were not given.
    final versions = _legalVersions ?? await _loadLegalVersions();
    if (!mounted) return;
    if (versions == null) {
      messenger.showSnackBar(
        SnackBar(
          content: Text(l10n.authErrorLegalVersionsUnavailable),
          backgroundColor: AppTheme.errorColor,
        ),
      );
      return;
    }

    final authProvider = context.read<AuthProvider>();
    final success = await authProvider.register(
      email: _emailController.text.trim(),
      password: _passwordController.text,
      firstName: _firstNameController.text.trim(),
      lastName: _lastNameController.text.trim(),
      registerAsDoctor: widget.isDoctor,
      specialization: widget.isDoctor ? _specialization : null,
      clinicAddress: widget.isDoctor ? _clinicAddressController.text.trim() : null,
      acceptedTermsVersion: versions.terms,
      acceptedPrivacyVersion: versions.privacy,
    );

    if (success && mounted) {
      final confirmationPath =
          widget.isDoctor ? '/signup/doctor/confirmation' : '/signup/confirmation';
      // Email via GoRouter extra, not the URL (keeps it out of web history).
      context.go(
        confirmationPath,
        extra: <String, String>{'email': _emailController.text.trim()},
      );
    } else if (mounted) {
      final error = authProvider.error;
      if (isEmailAlreadyRegisteredError(error)) {
        setState(() => _emailServerError = error);
        _formKey.currentState!.validate();
        return;
      }

      if (authProvider.errorCode == kLegalVersionMismatchCode) {
        // The texts changed since the screen loaded: reload and ask again.
        setState(() {
          _legalVersions = null;
          _acceptedTerms = false;
          _acceptedPrivacy = false;
        });
        _loadLegalVersions();
      }

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(error ?? context.l10n.authErrorRegistrationFailed),
          backgroundColor: AppTheme.errorColor,
        ),
      );
    }
  }

  Widget _passwordVisibilityButton({
    required bool obscure,
    required VoidCallback onPressed,
  }) {
    return IconButton(
      tooltip: obscure ? context.l10n.authShowPassword : context.l10n.authHidePassword,
      style: IconButton.styleFrom(
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        minimumSize: const Size(48, 48),
        padding: EdgeInsets.zero,
      ),
      icon: Icon(
        obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined,
        color: AppTheme.textColorSecondary,
        size: 24,
      ),
      onPressed: onPressed,
    );
  }

  Widget _fieldSpacer() => const SizedBox(height: 24);

  Widget _firstNameField() => NeumorphicInsetField(
        controller: _firstNameController,
        label: context.l10n.authFirstNameLabel,
        prefixIcon: Icons.person_outline,
        validator: (v) => (v == null || v.isEmpty) ? context.l10n.authFirstNameRequired : null,
      );

  Widget _lastNameField() => NeumorphicInsetField(
        controller: _lastNameController,
        label: context.l10n.authLastNameLabel,
        prefixIcon: Icons.person_outline,
        validator: (v) => (v == null || v.isEmpty) ? context.l10n.authLastNameRequired : null,
      );

  Widget _emailField() => NeumorphicInsetField(
        controller: _emailController,
        label: context.l10n.authEmailLabel,
        hint: 'name@beispiel.de',
        prefixIcon: Icons.mail_outline,
        keyboardType: TextInputType.emailAddress,
        autofillHints: const [AutofillHints.newUsername, AutofillHints.email],
        validator: (v) {
          if (_emailServerError != null) return _emailServerError;
          if (v == null || v.isEmpty) return context.l10n.authEmailRequired;
          if (!v.contains('@')) return context.l10n.authEmailInvalid;
          return null;
        },
      );

  Widget _specializationField() => NeumorphicInsetDropdown(
        label: context.l10n.authSpecializationLabel,
        prefixIcon: Icons.medical_services_outlined,
        value: _specialization,
        items: MedicalSpecializations.all,
        onChanged: (value) => setState(() => _specialization = value),
        validator: (v) => (v == null || v.isEmpty) ? context.l10n.authSpecializationRequired : null,
      );

  Widget _clinicAddressField() => NeumorphicInsetField(
        controller: _clinicAddressController,
        label: context.l10n.authClinicAddressLabel,
        hint: context.l10n.authClinicAddressHint,
        prefixIcon: Icons.local_hospital_outlined,
        validator: (v) => (v == null || v.isEmpty) ? context.l10n.authClinicAddressRequired : null,
      );

  Widget _passwordField() => NeumorphicInsetField(
        controller: _passwordController,
        label: context.l10n.authPasswordLabel,
        prefixIcon: Icons.lock_outline,
        obscureText: _obscurePassword,
        autofillHints: const [AutofillHints.newPassword],
        validator: (v) => PasswordPolicy.validate(v, context.l10n),
        suffix: _passwordVisibilityButton(
          obscure: _obscurePassword,
          onPressed: () => setState(() => _obscurePassword = !_obscurePassword),
        ),
      );

  Widget _confirmPasswordField() => NeumorphicInsetField(
        controller: _confirmPasswordController,
        label: context.l10n.authConfirmPasswordLabel,
        prefixIcon: Icons.lock_outline,
        obscureText: _obscureConfirmPassword,
        autofillHints: const [AutofillHints.newPassword],
        validator: (v) {
          if (v == null || v.isEmpty) return context.l10n.authConfirmPasswordRequired;
          if (v != _passwordController.text) return context.l10n.authPasswordsMismatch;
          return null;
        },
        suffix: _passwordVisibilityButton(
          obscure: _obscureConfirmPassword,
          onPressed: () => setState(() => _obscureConfirmPassword = !_obscureConfirmPassword),
        ),
      );

  Widget _fieldRowSpacer() => const SizedBox(width: 16);

  Widget _consentRow({
    required Key key,
    required bool value,
    required ValueChanged<bool> onChanged,
    required String text,
    required String linkLabel,
    required String legalPageType,
    required String? version,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Checkbox(
          key: key,
          value: value,
          activeColor: AppTheme.primaryBlue,
          // Disabled until the server's required versions are loaded, so
          // consent can only be given for a known version.
          onChanged: _legalVersions == null ? null : (v) => onChanged(v ?? false),
        ),
        const SizedBox(width: 4),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                GestureDetector(
                  onTap: _legalVersions == null ? null : () => onChanged(!value),
                  child: Text(
                    text,
                    style: FigmaUi.rubik(fontSize: 15, color: AppTheme.textColor),
                  ),
                ),
                Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: 4,
                  children: [
                    Semantics(
                      link: true,
                      child: TextButton(
                        // push keeps the filled-in form when the user comes back.
                        onPressed: () => context.push('/legal/$legalPageType'),
                        style: authLinkButtonStyle(
                          padding: const EdgeInsets.symmetric(horizontal: 0, vertical: 8),
                        ),
                        child: Text(
                          linkLabel,
                          style: FigmaUi.rubik(fontSize: 15, color: AppTheme.primaryBlue)
                              .copyWith(decoration: TextDecoration.underline),
                        ),
                      ),
                    ),
                    if (version != null)
                      Text(
                        context.l10n.authConsentVersion(version),
                        style: FigmaUi.bodyLight(
                          fontSize: 14,
                          color: AppTheme.textColorSecondary,
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _consentSection() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _consentRow(
          key: const ValueKey('signup-accept-terms'),
          value: _acceptedTerms,
          onChanged: (v) => setState(() => _acceptedTerms = v),
          text: context.l10n.authConsentTermsText,
          linkLabel: context.l10n.authConsentTermsLink,
          legalPageType: 'TERMS_CONDITIONS',
          version: _legalVersions?.terms,
        ),
        const SizedBox(height: 8),
        _consentRow(
          key: const ValueKey('signup-accept-privacy'),
          value: _acceptedPrivacy,
          onChanged: (v) => setState(() => _acceptedPrivacy = v),
          text: context.l10n.authConsentPrivacyText,
          linkLabel: context.l10n.authConsentPrivacyLink,
          legalPageType: 'PRIVACY_POLICY',
          version: _legalVersions?.privacy,
        ),
        if (!_consentGiven) ...[
          const SizedBox(height: 8),
          Text(
            context.l10n.authConsentRequiredHint,
            style: FigmaUi.bodyLight(fontSize: 14, color: AppTheme.textColorSecondary),
          ),
        ],
      ],
    );
  }

  Widget _passwordRulesHint() => PasswordRulesHint(password: _passwordController.text);

  List<Widget> _doctorFieldsAfterNames() {
    return [
      _fieldSpacer(),
      _specializationField(),
      _fieldSpacer(),
      _clinicAddressField(),
    ];
  }

  Widget _buildFields({required bool pairedRows}) {
    if (!pairedRows) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _emailField(),
          _fieldSpacer(),
          _firstNameField(),
          _fieldSpacer(),
          _lastNameField(),
          if (widget.isDoctor) ..._doctorFieldsAfterNames(),
          _fieldSpacer(),
          _passwordRulesHint(),
          _fieldSpacer(),
          _passwordField(),
          _fieldSpacer(),
          _confirmPasswordField(),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _emailField(),
        _fieldSpacer(),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: _firstNameField()),
            _fieldRowSpacer(),
            Expanded(child: _lastNameField()),
          ],
        ),
        if (widget.isDoctor) ..._doctorFieldsAfterNames(),
        _fieldSpacer(),
        _passwordRulesHint(),
        _fieldSpacer(),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: _passwordField()),
            _fieldRowSpacer(),
            Expanded(child: _confirmPasswordField()),
          ],
        ),
      ],
    );
  }

  Widget _buildForm({required bool pairedRows, required bool isWideWeb}) {
    final showWebLogo = kIsWeb && !isWideWeb;
    final title = widget.isDoctor ? context.l10n.authSignupDoctorTitle : context.l10n.authSignupTitle;
    final subtitle = widget.isDoctor
        ? context.l10n.authSignupDoctorSubtitle
        : context.l10n.authSignupSubtitle;

    return Padding(
      padding: EdgeInsets.fromLTRB(
        kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
        kIsWeb ? 32 : 32,
        kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
        24,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (showWebLogo) ...[
            Center(
              child: GestureDetector(
                onTap: () => context.go('/'),
                child: Image.asset(AppAssets.logo, height: 36, fit: BoxFit.contain),
              ),
            ),
            const SizedBox(height: 24),
          ],
          Text(
            title,
            style: FigmaUi.rubik(
              fontSize: 26,
              fontWeight: FontWeight.w600,
              color: AppTheme.textColor,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            subtitle,
            style: FigmaUi.bodyLight(fontSize: 18, color: AppTheme.primaryBlue),
          ),
          const SizedBox(height: 32),
          _buildFields(pairedRows: pairedRows),
          const SizedBox(height: 24),
          _consentSection(),
          const SizedBox(height: 24),
          Consumer<AuthProvider>(
            builder: (context, auth, _) => NeumorphicPillButton(
              key: const ValueKey('signup-submit'),
              label: context.l10n.authRegister,
              loading: auth.isLoading,
              onPressed: auth.isLoading || !_consentGiven ? null : _handleSignup,
            ),
          ),
          const SizedBox(height: 20),
          Center(
            child: TextButton(
              onPressed: () => context.go(widget.isDoctor ? '/login/doctor' : '/login'),
              style: authLinkButtonStyle(foregroundColor: AppTheme.textColor),
              child: Text.rich(
                TextSpan(
                  text: context.l10n.authAlreadyAccountPrompt,
                  style: FigmaUi.rubik(
                    fontSize: 17,
                    fontWeight: FontWeight.w400,
                    color: AppTheme.textColor,
                  ),
                  children: [
                    TextSpan(
                      text: context.l10n.authSignIn,
                      style: FigmaUi.rubik(
                        fontSize: 17,
                        fontWeight: FontWeight.w600,
                        color: AppTheme.primaryBlue,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildFormCard({required bool pairedRows, required bool isWideWeb}) {
    return Material(
      elevation: 0,
      color: AppTheme.background,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: AppTheme.navy.withValues(alpha: 0.08)),
      ),
      child: AutofillGroup(
        child: Form(
          key: _formKey,
          autovalidateMode: _autovalidate ? AutovalidateMode.onUserInteraction : AutovalidateMode.disabled,
          child: _buildForm(pairedRows: pairedRows, isWideWeb: isWideWeb),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (kIsWeb) {
      return Scaffold(
        backgroundColor: AppTheme.surface,
        body: LayoutBuilder(
          builder: (context, constraints) {
            final isWide = constraints.maxWidth >= 960;
            final pairedRows = constraints.maxWidth >= 480;
            final maxContentWidth = pairedRows ? 560.0 : 440.0;
            final formCard = _buildFormCard(pairedRows: pairedRows, isWideWeb: isWide);

            if (isWide) {
              return Row(
                children: [
                  Expanded(
                    child: AuthBrandPanel(
                      isDoctor: widget.isDoctor,
                      variant: AuthBrandPanelVariant.signup,
                    ),
                  ),
                  Expanded(
                    child: Center(
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.all(48),
                        child: ConstrainedBox(
                          constraints: BoxConstraints(maxWidth: maxContentWidth),
                          child: formCard,
                        ),
                      ),
                    ),
                  ),
                ],
              );
            }

            return Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: ConstrainedBox(
                  constraints: BoxConstraints(maxWidth: maxContentWidth),
                  child: formCard,
                ),
              ),
            );
          },
        ),
      );
    }

    final screenWidth = MediaQuery.sizeOf(context).width;
    final pairedRows = screenWidth >= 480;

    return Scaffold(
      backgroundColor: AppTheme.background,
      body: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(
            horizontal: AppTheme.screenHorizontalPadding,
            vertical: 16,
          ),
          child: Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxWidth: pairedRows ? 560 : 440),
              child: AutofillGroup(
                child: Form(
                  key: _formKey,
                  autovalidateMode:
                      _autovalidate ? AutovalidateMode.onUserInteraction : AutovalidateMode.disabled,
                  child: _buildForm(pairedRows: pairedRows, isWideWeb: false),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
