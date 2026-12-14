import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_web_plugins/url_strategy.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'config/stripe_init.dart';
import 'config/push_gateway.dart';
import 'config/push_route.dart';
import 'services/push_service.dart';
import 'widgets/push_notice.dart';
import 'config/app_theme.dart';
import 'l10n/app_localizations.dart';
import 'config/app_router.dart';
import 'config/app_scroll_behavior.dart';
import 'core/api_service.dart';
import 'services/auth_service.dart';
import 'services/payment_service.dart';
import 'providers/auth_provider.dart';
import 'providers/bluetooth_provider.dart';
import 'providers/cart_provider.dart';
import 'providers/locale_provider.dart';
import 'services/notification_service.dart';
import 'providers/notification_provider.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  if (kIsWeb) {
    usePathUrlStrategy();
  }

  await dotenv.load(fileName: '.env');

  if (!kIsWeb) {
    await initStripe();
  }

  final localeProvider = LocaleProvider();
  await localeProvider.initialize();

  final apiService = ApiService();
  final authService = AuthService(apiService);
  final paymentService = PaymentService(apiService);
  final notificationService = NotificationService(apiService);
  final notificationProvider = NotificationProvider(notificationService);
  final authProvider = AuthProvider(authService);
  final bluetoothProvider = BluetoothProvider();
  final cartProvider = CartProvider();

  apiService.onUnauthorized = () {
    if (authProvider.isEstablishingSession) return;
    if (authProvider.isAuthenticated) {
      authProvider.logout();
    }
  };

  if (kIsWeb) {
    await authService.clearLegacyWebAuthStorage();
  }

  await authProvider.initialize();

  runApp(
    MyApp(
      localeProvider: localeProvider,
      authProvider: authProvider,
      bluetoothProvider: bluetoothProvider,
      cartProvider: cartProvider,
      apiService: apiService,
      authService: authService,
      paymentService: paymentService,
      notificationProvider: notificationProvider,
      notificationService: notificationService,
    ),
  );
}

class MyApp extends StatefulWidget {
  final LocaleProvider localeProvider;
  final AuthProvider authProvider;
  final BluetoothProvider bluetoothProvider;
  final CartProvider cartProvider;
  final ApiService apiService;
  final AuthService authService;
  final PaymentService paymentService;
  final NotificationProvider notificationProvider;
  final NotificationService notificationService;

  const MyApp({
    super.key,
    required this.localeProvider,
    required this.authProvider,
    required this.bluetoothProvider,
    required this.cartProvider,
    required this.apiService,
    required this.authService,
    required this.paymentService,
    required this.notificationProvider,
    required this.notificationService,
  });

  @override
  State<MyApp> createState() => _MyAppState();
}

class _MyAppState extends State<MyApp> with WidgetsBindingObserver {
  late final GoRouter _router;
  late final PushController _push;
  final GlobalKey<ScaffoldMessengerState> _messengerKey =
      GlobalKey<ScaffoldMessengerState>();
  bool _pushWasAuthenticated = false;

  @override
  void initState() {
    super.initState();
    _router = AppRouter.createRouter(widget.authProvider);
    _push = PushController(
      gateway: createPushGateway(),
      api: widget.notificationService,
      isDoctor: () => widget.authProvider.isDoctor,
      navigate: _router.go,
      isBusy: () => PushRoute.isUninterruptible(
        _router.routeInformationProvider.value.uri.path,
      ),
      onForeground: _showForegroundNotice,
      onOpened: widget.notificationProvider.refresh,
    );
    WidgetsBinding.instance.addObserver(this);
    widget.authProvider.beforeLogout = _push.stop;
    widget.authProvider.addListener(_syncPush);
    // Start after the first frame so the router exists for tap navigation.
    WidgetsBinding.instance.addPostFrameCallback((_) => _syncPush());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && widget.authProvider.isAuthenticated) {
      widget.notificationProvider.refresh();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.authProvider.removeListener(_syncPush);
    super.dispose();
  }

  void _syncPush() {
    final authed = widget.authProvider.isAuthenticated;
    if (authed == _pushWasAuthenticated) return;
    _pushWasAuthenticated = authed;
    if (authed && !kIsWeb) {
      _push.start();
    }
  }

  void _showForegroundNotice(PushMessage message) {
    widget.notificationProvider.refresh();
    final messenger = _messengerKey.currentState;
    final context = _messengerKey.currentContext;
    if (messenger == null || context == null) return;
    final l10n = AppLocalizations.of(context);
    final location = PushRoute.parse(
      message.data,
      isDoctor: widget.authProvider.isDoctor,
    );
    showPushForegroundNotice(
      messenger,
      l10n,
      location: location,
      onView: _router.go,
    );
  }

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        ChangeNotifierProvider.value(value: widget.authProvider),
        ChangeNotifierProvider.value(value: widget.bluetoothProvider),
        ChangeNotifierProvider.value(value: widget.cartProvider),
        ChangeNotifierProvider.value(value: widget.localeProvider),
        ChangeNotifierProvider.value(value: widget.notificationProvider),
        Provider<ApiService>.value(value: widget.apiService),
        Provider<AuthService>.value(value: widget.authService),
        Provider<PaymentService>.value(value: widget.paymentService),
      ],
      child: Builder(
        builder: (context) {
          final locale = context.watch<LocaleProvider>().locale;
          return MaterialApp.router(
            title: 'HomeDX',
            debugShowCheckedModeBanner: false,
            theme: AppTheme.lightTheme,
            scrollBehavior: const AppScrollBehavior(),
            scaffoldMessengerKey: _messengerKey,
            routerConfig: _router,
            locale: locale,
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: const [
              AppLocalizations.delegate,
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
          );
        },
      ),
    );
  }
}
