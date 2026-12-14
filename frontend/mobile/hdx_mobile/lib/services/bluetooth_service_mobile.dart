import 'dart:async';
import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kDebugMode, visibleForTesting;
import 'package:flutter_blue_plus/flutter_blue_plus.dart' hide BluetoothService;
import 'package:flutter_blue_plus/flutter_blue_plus.dart' as blue show BluetoothService;
import 'package:permission_handler/permission_handler.dart';

/// flutter_blue_plus logs scan results, device names/ids and GATT traffic at
/// its default log level. Outside debug builds turn its logging off (PHI and
/// device identifiers must not reach the device log). Errors are ignored:
/// logging configuration must never block app start.
Future<void> configureBluetoothPluginLogging() async {
  if (kDebugMode) return;
  try {
    await FlutterBluePlus.setLogLevel(LogLevel.none, color: false);
  } catch (_) {
    // Platform without flutter_blue_plus support: nothing to configure.
  }
}

class BluetoothDeviceInfo {
  final String id;
  final String name;
  final BluetoothDevice device;
  final int? rssi;
  final bool isConnected;

  BluetoothDeviceInfo({
    required this.id,
    required this.name,
    required this.device,
    this.rssi,
    this.isConnected = false,
  });
}

class AppBluetoothService {
  static final AppBluetoothService _instance = AppBluetoothService._internal();
  factory AppBluetoothService() => _instance;
  AppBluetoothService._internal();

  StreamSubscription<BluetoothAdapterState>? _adapterStateSubscription;
  StreamSubscription<List<ScanResult>>? _scanSubscription;
  BluetoothDevice? _connectedDevice;
  final List<BluetoothDeviceInfo> _discoveredDevices = [];
  bool _isScanning = false;
  bool _isConnected = false;

  // Getters
  bool get isScanning => _isScanning;
  bool get isConnected => _isConnected;
  BluetoothDevice? get connectedDevice => _connectedDevice;
  List<BluetoothDeviceInfo> get discoveredDevices => _discoveredDevices;

  // Stream controllers for state updates
  final _connectionStateController = StreamController<bool>.broadcast();
  final _devicesController = StreamController<List<BluetoothDeviceInfo>>.broadcast();
  final _dataController = StreamController<List<int>>.broadcast();

  Stream<bool> get connectionStateStream => _connectionStateController.stream;
  Stream<List<BluetoothDeviceInfo>> get devicesStream => _devicesController.stream;
  Stream<List<int>> get dataStream => _dataController.stream;

  /// Initialize Bluetooth service
  Future<void> initialize() async {
    // Listen to adapter state changes
    _adapterStateSubscription = FlutterBluePlus.adapterState.listen((state) {
      if (state == BluetoothAdapterState.on) {
        // Bluetooth is on
      } else if (state == BluetoothAdapterState.off) {
        // Bluetooth is off
        _isConnected = false;
        _connectedDevice = null;
        _connectionStateController.add(false);
      }
    });

    // Check current connected devices
    try {
      final devices = FlutterBluePlus.connectedDevices;
      _isConnected = devices.isNotEmpty;
      if (devices.isNotEmpty) {
        _connectedDevice = devices.first;
      } else {
        _connectedDevice = null;
      }
      _connectionStateController.add(_isConnected);
    } catch (e) {
      // Ignore errors during initialization
    }
  }

  /// Runtime permissions per platform. [isAndroid]/[isIOS]/[request] are
  /// injectable for tests; defaults use the real platform and permission_handler.
  @visibleForTesting
  Future<void> ensurePlatformPermissions({
    bool? isAndroid,
    bool? isIOS,
    Future<PermissionStatus> Function(Permission permission)? request,
  }) async {
    final onAndroid = isAndroid ?? Platform.isAndroid;
    final onIOS = isIOS ?? Platform.isIOS;
    Future<PermissionStatus> ask(Permission p) => request != null ? request(p) : p.request();

    // Android 12+ (API 31+): Cube SDK and flutter_blue_plus need these at runtime.
    if (onAndroid) {
      final scan = await ask(Permission.bluetoothScan);
      final connect = await ask(Permission.bluetoothConnect);
      if (!scan.isGranted || !connect.isGranted) {
        throw Exception(
          'Bluetooth „Geräte in der Nähe“ / Scan und Verbinden ist erforderlich. Bitte in den App-Einstellungen erlauben.',
        );
      }
    }

    if (onIOS) {
      // CoreBluetooth needs only the Bluetooth permission, not location.
      final bluetooth = await ask(Permission.bluetooth);
      if (!bluetooth.isGranted) {
        throw Exception(
          'Bluetooth-Berechtigung ist erforderlich. Bitte in den iOS-Einstellungen erlauben.',
        );
      }
      return;
    }

    // Location (still required on many Android builds for BLE scan / discovery)
    final locationStatus = await ask(Permission.locationWhenInUse);
    if (!locationStatus.isGranted) {
      throw Exception('Standort-Berechtigung ist für Bluetooth-Scan nötig. Bitte erlauben.');
    }
  }

  /// Check and request Bluetooth permissions
  Future<bool> requestPermissions() async {
    // Check if Bluetooth is supported
    if (await FlutterBluePlus.isSupported == false) {
      throw Exception('Bluetooth is not supported on this device');
    }

    await ensurePlatformPermissions();

    await ensureAdapterOn();

    return true;
  }

  /// Throws unless the Bluetooth adapter is on (fail closed).
  /// On iOS the adapter state is `unknown` right after CBCentralManager is
  /// created, so wait (bounded) for the first non-unknown state. Android uses
  /// the first emitted state as before. [states]/[isIOS]/[iosTimeout] are
  /// injectable for tests.
  @visibleForTesting
  Future<void> ensureAdapterOn({
    bool? isIOS,
    Stream<BluetoothAdapterState>? states,
    Duration iosTimeout = const Duration(seconds: 3),
  }) async {
    final adapterState = await settledAdapterState(
      isIOS: isIOS,
      states: states,
      iosTimeout: iosTimeout,
    );
    if (adapterState != BluetoothAdapterState.on) {
      throw Exception('Bluetooth is not enabled. Please enable Bluetooth in settings.');
    }
  }

  /// Current adapter state. On iOS the first state after launch is
  /// `unknown` until CBCentralManager reports, so this waits (bounded) for
  /// the first non-unknown state; on timeout it returns `unknown`. Android
  /// returns the first emitted state, as before.
  @visibleForTesting
  Future<BluetoothAdapterState> settledAdapterState({
    bool? isIOS,
    Stream<BluetoothAdapterState>? states,
    Duration iosTimeout = const Duration(seconds: 3),
  }) {
    final stream = states ?? FlutterBluePlus.adapterState;
    if (isIOS ?? Platform.isIOS) {
      return stream
          .where((s) => s != BluetoothAdapterState.unknown)
          .first
          .timeout(iosTimeout, onTimeout: () => BluetoothAdapterState.unknown);
    }
    return stream.first;
  }

  /// Check if Bluetooth is enabled
  Future<bool> isBluetoothEnabled({
    bool? isIOS,
    Stream<BluetoothAdapterState>? states,
    Duration iosTimeout = const Duration(seconds: 3),
  }) async {
    final adapterState = await settledAdapterState(
      isIOS: isIOS,
      states: states,
      iosTimeout: iosTimeout,
    );
    return adapterState == BluetoothAdapterState.on;
  }

  /// Turn on Bluetooth (Android only)
  Future<void> turnOnBluetooth() async {
    await FlutterBluePlus.turnOn();
  }

  /// Start scanning for Bluetooth devices
  Future<void> startScan({Duration timeout = const Duration(seconds: 10)}) async {
    if (_isScanning) {
      return;
    }

    await requestPermissions();

    if (!await isBluetoothEnabled()) {
      throw Exception('Bluetooth is not enabled');
    }

    _isScanning = true;
    _discoveredDevices.clear();
    _devicesController.add(_discoveredDevices);

    // Start scanning
    await FlutterBluePlus.startScan(timeout: timeout);

    // Listen to scan results
    _scanSubscription = FlutterBluePlus.scanResults.listen((results) {
      _discoveredDevices.clear();
      
      for (var result in results) {
        final device = result.device;
        final deviceInfo = BluetoothDeviceInfo(
          id: device.remoteId.str,
          name: device.platformName.isNotEmpty 
              ? device.platformName 
              : 'Unknown Device',
          device: device,
          rssi: result.rssi,
          isConnected: device.isConnected,
        );

        // Avoid duplicates
        if (!_discoveredDevices.any((d) => d.id == deviceInfo.id)) {
          _discoveredDevices.add(deviceInfo);
        }
      }

      _devicesController.add(List.from(_discoveredDevices));
    });
  }

  /// Stop scanning for Bluetooth devices
  Future<void> stopScan() async {
    if (!_isScanning) {
      return;
    }

    await FlutterBluePlus.stopScan();
    await _scanSubscription?.cancel();
    _scanSubscription = null;
    _isScanning = false;
  }

  /// Connect to a Bluetooth device
  Future<void> connect(BluetoothDevice device) async {
    try {
      // Disconnect from current device if connected
      if (_connectedDevice != null && _connectedDevice != device) {
        await disconnect();
      }

      // Connect to the new device
      await device.connect(
        timeout: const Duration(seconds: 15),
        autoConnect: false,
      );

      _connectedDevice = device;
      _isConnected = true;
      _connectionStateController.add(true);

      // Discover services after connection
      await device.discoverServices();
    } catch (e) {
      _isConnected = false;
      _connectedDevice = null;
      _connectionStateController.add(false);
      rethrow;
    }
  }

  /// Disconnect from the current device
  Future<void> disconnect() async {
    if (_connectedDevice != null) {
      try {
        await _connectedDevice!.disconnect();
      } catch (e) {
        // Ignore errors during disconnect
      }
    }

    _connectedDevice = null;
    _isConnected = false;
    _connectionStateController.add(false);
  }

  /// Read data from a characteristic
  Future<List<int>> readCharacteristic(
    BluetoothCharacteristic characteristic,
  ) async {
    try {
      final value = await characteristic.read();
      _dataController.add(value);
      return value;
    } catch (e) {
      throw Exception('Failed to read characteristic: $e');
    }
  }

  /// Write data to a characteristic
  Future<void> writeCharacteristic(
    BluetoothCharacteristic characteristic,
    List<int> value, {
    bool withoutResponse = false,
  }) async {
    try {
      await characteristic.write(
        value,
        withoutResponse: withoutResponse,
      );
    } catch (e) {
      throw Exception('Failed to write characteristic: $e');
    }
  }

  /// Subscribe to notifications from a characteristic
  Stream<List<int>> subscribeToCharacteristic(
    BluetoothCharacteristic characteristic,
  ) {
    try {
      characteristic.setNotifyValue(true);
      return characteristic.onValueReceived;
    } catch (e) {
      throw Exception('Failed to subscribe to characteristic: $e');
    }
  }

  /// Get services from connected device
  Future<List<blue.BluetoothService>> getServices() async {
    if (_connectedDevice == null || !_isConnected) {
      throw Exception('No device connected');
    }

    try {
      final services = await _connectedDevice!.discoverServices();
      return services;
    } catch (e) {
      throw Exception('Failed to discover services: $e');
    }
  }

  /// Get characteristics from a service
  List<BluetoothCharacteristic> getCharacteristics(blue.BluetoothService service) {
    return service.characteristics;
  }

  /// Cleanup resources
  void dispose() {
    stopScan();
    disconnect();
    _adapterStateSubscription?.cancel();
    _connectionStateController.close();
    _devicesController.close();
    _dataController.close();
  }
}

