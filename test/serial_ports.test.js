const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  FNIRSI_VID,
  KNOWN_USB_VIDS,
  isOpenDwsSerial,
  isOpenDwsFnirsi,
  is2c23tFnirsi,
  isIps3608Fnirsi,
  parseServiceEnumInstances,
  sortComPorts,
  normalizePreferredPort,
  parseSerialCommOutput,
  parseUsbPortMap,
  buildPortEntries,
  pickTargetPort
} = require('../src/serial_ports');
const SerialManager = require('../src/serial_manager');
const deLocale = require('../src/i18n/locales/de');
const enLocale = require('../src/i18n/locales/en');
const frLocale = require('../src/i18n/locales/fr');

describe('serial_ports registry parsing & prioritization', () => {
  it('parses SERIALCOMM output, ignores Bluetooth, and sorts numerically', () => {
    const raw = [
      'HKEY_LOCAL_MACHINE\\HARDWARE\\DEVICEMAP\\SERIALCOMM',
      '    \\Device\\USBSER000    REG_SZ    COM10',
      '    \\Device\\BthModem0    REG_SZ    COM7',
      '    \\Device\\Serial0      REG_SZ    COM2',
      '    \\Device\\VCP0         REG_SZ    COM4',
      '    \\Device\\Bluetooth_1  REG_SZ    COM9'
    ].join('\r\n');

    assert.deepEqual(parseSerialCommOutput(raw), ['COM2', 'COM4', 'COM10']);
    assert.deepEqual(sortComPorts(['COM10', 'com2', 'COM4', 'COM2', 'invalid']), ['COM2', 'COM4', 'COM10']);
  });

  it('parses USB Enum PortName entries and extracts VID/PID metadata', () => {
    const usbRaw = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_1A86&PID_7523\\5&1234\\Device Parameters',
      '    PortName    REG_SZ    COM10',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\IPS3608\\Device Parameters',
      '    PortName    REG_SZ    COM4',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_DEAD&PID_BEEF\\1\\Device Parameters',
      '    PortName    REG_SZ    COM12',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5720&MI_01\\6&34717737\\Device Parameters',
      '    PortName    REG_SZ    COM8'
    ].join('\r\n');

    const usbMap = parseUsbPortMap(usbRaw);
    assert.equal(usbMap.get('COM4').vid, FNIRSI_VID);
    assert.equal(usbMap.get('COM4').pid, '5740');
    assert.equal(usbMap.get('COM4').isFnirsi, true);
    assert.equal(usbMap.get('COM8').vid, FNIRSI_VID);
    assert.equal(usbMap.get('COM8').pid, '5720');
    assert.equal(usbMap.get('COM8').isFnirsi, false);
    assert.equal(isIps3608Fnirsi('2e3c', '5740'), true);
    assert.equal(isIps3608Fnirsi('2e3c', '5720'), false);
    assert.equal(usbMap.get('COM10').isKnownUsb, true);
    assert.equal(usbMap.get('COM10').isFnirsi, false);
    assert.equal(usbMap.get('COM12').isUsb, true);
    assert.equal(usbMap.get('COM12').isKnownUsb, false);
    assert.ok(KNOWN_USB_VIDS.has('1a86'));
  });

  it('parses live Services\\<svc>\\Enum instances cleanly', () => {
    const svcRaw = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\usbser\\Enum',
      '    Count    REG_DWORD    0x2',
      '    NextInstance    REG_DWORD    0x2',
      '    0    REG_SZ    USB\\VID_2E3C&PID_5740\\IPS3608',
      '    1    REG_SZ    USB\\VID_2E3C&PID_5720&MI_01\\2C23T'
    ].join('\r\n');
    assert.deepEqual(parseServiceEnumInstances(svcRaw), [
      'USB\\VID_2E3C&PID_5740\\IPS3608',
      'USB\\VID_2E3C&PID_5720&MI_01\\2C23T'
    ]);
  });

  it('sorts ports by isFnirsi -> isKnownUsb -> isUsb -> numeric COM number', () => {
    const usbRaw = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_1A86&PID_7523\\1\\Device Parameters',
      '    PortName    REG_SZ    COM10',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_10C4&PID_EA60\\1\\Device Parameters',
      '    PortName    REG_SZ    COM2',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\1\\Device Parameters',
      '    PortName    REG_SZ    COM12',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\2\\Device Parameters',
      '    PortName    REG_SZ    COM4'
    ].join('\r\n');

    const entries = buildPortEntries(['COM1', 'COM10', 'COM2', 'COM12', 'COM4'], parseUsbPortMap(usbRaw));
    assert.deepEqual(
      entries.map((e) => e.comPort),
      ['COM4', 'COM12', 'COM2', 'COM10', 'COM1']
    );
  });

  it('selects AUTO or manual preferredPort accurately', () => {
    const ports = [
      { comPort: 'COM1', isFnirsi: false, isKnownUsb: false, isUsb: false },
      { comPort: 'COM10', isFnirsi: false, isKnownUsb: true, isUsb: true },
      { comPort: 'COM4', isFnirsi: true, isKnownUsb: true, isUsb: true }
    ];

    assert.equal(normalizePreferredPort(' com5 '), 'COM5');
    assert.equal(normalizePreferredPort('auto'), 'AUTO');
    assert.equal(normalizePreferredPort('bad'), 'AUTO');

    assert.equal(pickTargetPort({ ports, preferredPort: 'AUTO' }), 'COM4');
    assert.equal(pickTargetPort({ ports, preferredPort: 'COM10' }), 'COM10');
    assert.equal(pickTargetPort({ ports, preferredPort: 'COM99' }), null);
    assert.equal(pickTargetPort({ ports: [ports[0]], preferredPort: 'AUTO' }), null);
  });

  it('distinguishes IPS3608 from OpenDWS-200 (DWS200-P1 / OpenDWS-200) sharing VID_2E3C&PID_5740', () => {
    const usbRaw = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\DWS200-P1\\Device Parameters',
      '    PortName    REG_SZ    COM4',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\OPENDWS-200\\Device Parameters',
      '    PortName    REG_SZ    COM6',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5740\\05D6110B5425\\Device Parameters',
      '    PortName    REG_SZ    COM7',
      '',
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_2E3C&PID_5720&MI_01\\6&3471\\Device Parameters',
      '    PortName    REG_SZ    COM8'
    ].join('\r\n');

    const usbMap = parseUsbPortMap(usbRaw);
    const entries = buildPortEntries(['COM4', 'COM6', 'COM7', 'COM8'], usbMap);
    const byPort = new Map(entries.map((e) => [e.comPort, e]));

    assert.equal(isOpenDwsSerial('DWS200-P1'), true);
    assert.equal(isOpenDwsSerial('OpenDWS-200'), true);
    assert.equal(isOpenDwsSerial('05D6110B5425'), false);
    assert.equal(isOpenDwsFnirsi('2e3c', '5740', 'DWS200-P1'), true);
    assert.equal(is2c23tFnirsi('2e3c', '5720'), true);

    assert.equal(byPort.get('COM4').isOpenDws, true);
    assert.equal(byPort.get('COM4').isFnirsi, false);
    assert.equal(byPort.get('COM6').isOpenDws, true);
    assert.equal(byPort.get('COM6').isFnirsi, false);
    assert.equal(byPort.get('COM7').isFnirsi, true);
    assert.equal(byPort.get('COM7').isOpenDws, false);
    assert.equal(byPort.get('COM8').is2c23t, true);
    assert.equal(byPort.get('COM8').isFnirsi, false);

    // Even though DWS-200 is on lower COM4, AUTO must pick COM7 (IPS3608)
    assert.equal(pickTargetPort({ ports: entries, preferredPort: 'AUTO' }), 'COM7');

    // If only DWS-200 + 2C23T are present, AUTO must NOT grab either
    const onlyForeign = entries.filter((e) => e.comPort !== 'COM7');
    assert.equal(pickTargetPort({ ports: onlyForeign, preferredPort: 'AUTO' }), null);
  });
});

describe('SerialManager overlap guard & preferredPort', () => {
  it('stores normalized preferredPort and deduplicates concurrent listPorts calls', async () => {
    const mgr = new SerialManager();
    assert.equal(mgr.getPreferredPort(), 'AUTO');
    assert.equal(mgr.setPreferredPort('com8'), 'COM8');
    assert.equal(mgr.getPreferredPort(), 'COM8');
    assert.equal(mgr.setPreferredPort('invalid'), 'AUTO');

    const p1 = mgr.listPorts();
    const p2 = mgr.listPorts();
    assert.strictEqual(p1, p2);
    const res = await p1;
    assert.ok(Array.isArray(res.ports));

    mgr.connected = true;
    assert.equal(await mgr.autoConnect(), null);
    mgr.connected = false;
  });
});

describe('i18n locale key parity', () => {
  it('keeps de, en, and fr locale keys synchronized', () => {
    const deKeys = Object.keys(deLocale).sort();
    const enKeys = Object.keys(enLocale).sort();
    const frKeys = Object.keys(frLocale).sort();
    assert.deepEqual(enKeys, deKeys);
    assert.deepEqual(frKeys, deKeys);
    assert.ok(deKeys.includes('header.com_auto'));
    assert.ok(deKeys.includes('header.com_port_title'));
  });
});
