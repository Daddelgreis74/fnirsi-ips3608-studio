const { execFile } = require('child_process');

// 2E3C = Artery AT32 USB-CDC (FNIRSI IPS3608 uses 2E3C:5740, 2C23T uses 2E3C:5720), plus common USB-UART bridge VIDs
const FNIRSI_VID = '2e3c';
const FNIRSI_2C23T_PID = '5720';
const KNOWN_USB_VIDS = new Set(['2e3c', '1a86', '10c4', '0403', '0483', '067b']);
const USB_SERIAL_SERVICES = ['usbser', 'CH341SER_A64', 'CH341SER', 'silabser', 'FTSER2K', 'Ser2pl'];

function isOpenDwsSerial(serialOrInstance) {
  return /OPENDWS|DWS200/i.test(String(serialOrInstance || ''));
}

function is2c23tFnirsi(vid, pid) {
  return String(vid || '').toLowerCase() === FNIRSI_VID && String(pid || '').toLowerCase() === FNIRSI_2C23T_PID;
}

function isOpenDwsFnirsi(vid, pid, serialOrInstance = '') {
  return (
    String(vid || '').toLowerCase() === FNIRSI_VID &&
    String(pid || '').toLowerCase() !== FNIRSI_2C23T_PID &&
    isOpenDwsSerial(serialOrInstance)
  );
}

function isIps3608Fnirsi(vid, pid, serialOrInstance = '') {
  return (
    String(vid || '').toLowerCase() === FNIRSI_VID &&
    String(pid || '').toLowerCase() !== FNIRSI_2C23T_PID &&
    !isOpenDwsSerial(serialOrInstance)
  );
}

function parseServiceEnumInstances(stdout) {
  const instances = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const m = rawLine.match(/^\s*\d+\s+REG_SZ\s+(.+)$/i);
    if (m && m[1].trim()) {
      instances.push(m[1].trim());
    }
  }
  return [...new Set(instances)];
}

function parseComNumber(comPort) {
  const m = String(comPort || '').trim().match(/^COM(\d+)$/i);
  return m ? Number.parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
}

function comparePorts(a, b) {
  const fnirsiDiff = (b.isFnirsi ? 1 : 0) - (a.isFnirsi ? 1 : 0);
  if (fnirsiDiff !== 0) return fnirsiDiff;

  const aForeign = (a.isOpenDws || a.is2c23t) ? 1 : 0;
  const bForeign = (b.isOpenDws || b.is2c23t) ? 1 : 0;
  if (aForeign !== bForeign) return aForeign - bForeign;

  const knownDiff = (b.isKnownUsb ? 1 : 0) - (a.isKnownUsb ? 1 : 0);
  if (knownDiff !== 0) return knownDiff;

  const usbDiff = (b.isUsb ? 1 : 0) - (a.isUsb ? 1 : 0);
  if (usbDiff !== 0) return usbDiff;

  return parseComNumber(a.comPort) - parseComNumber(b.comPort);
}

function sortComPorts(ports) {
  const seen = new Set();
  for (const raw of ports || []) {
    const s = String(raw || '').trim().toUpperCase();
    if (/^COM\d+$/.test(s)) seen.add(s);
  }
  return [...seen].sort((a, b) => parseComNumber(a) - parseComNumber(b));
}

function normalizePreferredPort(port) {
  const s = String(port || '').trim().toUpperCase();
  if (!s || s === 'AUTO') return 'AUTO';
  if (/^COM\d+$/.test(s)) return s;
  return 'AUTO';
}

function parseSerialCommOutput(stdout) {
  const found = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (/bluetooth|bthmodem/i.test(line)) continue;
    const m = line.match(/REG_SZ\s+(COM\d+)\b/i);
    if (m) found.push(m[1].toUpperCase());
  }
  return sortComPorts(found);
}

function parseUsbPortMap(stdout) {
  const map = new Map();
  let currentVid = null;
  let currentPid = null;
  let currentInstance = '';

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\/i.test(line)) {
      const vidMatch = line.match(/VID_([0-9A-F]{4})/i);
      const pidMatch = line.match(/PID_([0-9A-F]{4})/i);
      currentVid = vidMatch ? vidMatch[1].toLowerCase() : null;
      currentPid = pidMatch ? pidMatch[1].toLowerCase() : null;
      currentInstance = line;
      continue;
    }

    const portMatch = line.match(/^PortName\s+REG_SZ\s+(COM\d+)\b/i);
    if (portMatch && currentVid) {
      const comPort = portMatch[1].toUpperCase();
      const candidate = {
        comPort,
        vid: currentVid,
        pid: currentPid,
        instanceId: currentInstance,
        isUsb: true,
        isFnirsi: isIps3608Fnirsi(currentVid, currentPid, currentInstance),
        isOpenDws: isOpenDwsFnirsi(currentVid, currentPid, currentInstance),
        is2c23t: is2c23tFnirsi(currentVid, currentPid),
        isKnownUsb: KNOWN_USB_VIDS.has(currentVid)
      };
      const prev = map.get(comPort);
      if (!prev || comparePorts(candidate, prev) < 0) {
        map.set(comPort, candidate);
      }
    }
  }

  return map;
}

function buildPortEntries(activePorts, usbMap) {
  const entries = [];
  for (const comPort of sortComPorts(activePorts)) {
    const meta = usbMap && usbMap.get(comPort);
    const vid = meta ? meta.vid : null;
    const pid = meta ? meta.pid : null;
    const instanceId = meta ? (meta.instanceId || '') : '';
    const isFnirsi = isIps3608Fnirsi(vid, pid, instanceId);
    const isOpenDws = isOpenDwsFnirsi(vid, pid, instanceId);
    const is2c23t = is2c23tFnirsi(vid, pid);
    const isKnownUsb = vid ? KNOWN_USB_VIDS.has(vid) : false;
    const isUsb = meta ? Boolean(meta.isUsb) : false;
    const name = isFnirsi
      ? 'FNIRSI IPS3608'
      : isOpenDws
        ? 'OpenDWS-200'
        : is2c23t
          ? 'FNIRSI 2C23T'
          : (isUsb ? `USB Serial (${vid || 'USB'})` : comPort);
    entries.push({
      comPort,
      port: comPort,
      name,
      vid,
      pid,
      instanceId,
      isUsb,
      isFnirsi,
      isOpenDws,
      is2c23t,
      isKnownUsb
    });
  }
  entries.sort(comparePorts);
  return entries;
}

function pickTargetPort({ ports = [], activePorts = null, preferredPort = 'AUTO' }) {
  const pref = normalizePreferredPort(preferredPort);
  const available = Array.isArray(activePorts)
    ? sortComPorts(activePorts)
    : sortComPorts(ports.map((p) => (typeof p === 'string' ? p : p && p.comPort)));

  if (pref !== 'AUTO') {
    return available.includes(pref) ? pref : null;
  }

  if (Array.isArray(ports) && ports.length > 0) {
    const sorted = [...ports].sort(comparePorts);
    const best =
      sorted.find((p) => p.isFnirsi) ||
      sorted.find((p) => !p.isOpenDws && !p.is2c23t && (p.isKnownUsb || p.isUsb));
    return best ? best.comPort : null;
  }

  return null;
}

function execReg(args, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      args,
      { timeout, encoding: 'utf8', windowsHide: true },
      (err, stdout) => {
        if (err) {
          return resolve({ ok: false, stdout: stdout || '', code: err.code || 1 });
        }
        resolve({ ok: true, stdout: stdout || '', code: 0 });
      }
    );
  });
}

async function listActivePortsFromRegistry() {
  const res = await execReg(['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM']);
  if (!res.ok && res.code === 'ENOENT') return null;
  if (!res.ok) return [];
  return parseSerialCommOutput(res.stdout);
}

async function listUsbPortMetaFromRegistry() {
  const svcResults = await Promise.all(
    USB_SERIAL_SERVICES.map((svc) => execReg(['query', `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${svc}\\Enum`], 2500))
  );
  const instances = [];
  for (const r of svcResults) {
    if (r.ok) instances.push(...parseServiceEnumInstances(r.stdout));
  }
  const uniqueInstances = [...new Set(instances)];
  if (uniqueInstances.length === 0) return new Map();

  const portResults = await Promise.all(
    uniqueInstances.map(async (inst) => {
      const sub = await execReg(['query', `HKLM\\SYSTEM\\CurrentControlSet\\Enum\\${inst}\\Device Parameters`, '/v', 'PortName'], 2500);
      return { inst, stdout: sub.ok ? sub.stdout : '' };
    })
  );

  const map = new Map();
  for (const { inst, stdout } of portResults) {
    const portMatch = stdout.match(/PortName\s+REG_SZ\s+(COM\d+)\b/i);
    if (!portMatch) continue;
    const comPort = portMatch[1].toUpperCase();
    const vidMatch = inst.match(/VID_([0-9A-F]{4})/i);
    const pidMatch = inst.match(/PID_([0-9A-F]{4})/i);
    const vid = vidMatch ? vidMatch[1].toLowerCase() : null;
    const pid = pidMatch ? pidMatch[1].toLowerCase() : null;
    const isUsb = Boolean(vid) || /^USB\\/i.test(inst);
    const candidate = {
      comPort,
      vid,
      pid,
      instanceId: inst,
      isUsb,
      isFnirsi: isIps3608Fnirsi(vid, pid, inst),
      isOpenDws: isOpenDwsFnirsi(vid, pid, inst),
      is2c23t: is2c23tFnirsi(vid, pid),
      isKnownUsb: vid ? KNOWN_USB_VIDS.has(vid) : false
    };
    const prev = map.get(comPort);
    if (!prev || comparePorts(candidate, prev) < 0) {
      map.set(comPort, candidate);
    }
  }
  return map;
}

function listPortsViaPowerShell(timeout = 10000) {
  const psScript = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$items = @()',
    'try {',
    '  Get-PnpDevice -Class Ports -Status OK -ErrorAction Stop | ForEach-Object {',
    "    if ($_.FriendlyName -match '\\((COM\\d+)\\)') {",
    '      $items += [PSCustomObject]@{ Name = $_.FriendlyName; DeviceID = $_.InstanceId }',
    '    }',
    '  }',
    '} catch {}',
    'if ($items.Count -eq 0) {',
    '  try {',
    '    Get-CimInstance Win32_PnPEntity -Filter "Name LIKE \'%(COM%)\'" -ErrorAction SilentlyContinue | ForEach-Object {',
    '      $items += [PSCustomObject]@{ Name = $_.Name; DeviceID = $_.DeviceID }',
    '    }',
    '  } catch {}',
    '}',
    '$items | ConvertTo-Json -Compress'
  ].join('; ');

  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout, encoding: 'utf8', windowsHide: true },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return resolve([]);
        try {
          let items = JSON.parse(stdout.trim());
          if (!Array.isArray(items)) items = [items];
          const ports = [];
          for (const item of items) {
            const name = item && item.Name ? String(item.Name) : '';
            const devId = item && item.DeviceID ? String(item.DeviceID) : '';
            const comMatch = name.match(/\((COM\d+)\)/i);
            if (!comMatch) continue;
            if (/bluetooth/i.test(name) || /BTHENUM/i.test(devId)) continue;
            const comPort = comMatch[1].toUpperCase();
            const vidMatch = devId.match(/VID_([0-9A-F]{4})/i);
            const pidMatch = devId.match(/PID_([0-9A-F]{4})/i);
            const vid = vidMatch ? vidMatch[1].toLowerCase() : null;
            const pid = pidMatch ? pidMatch[1].toLowerCase() : null;
            const isUsb = Boolean(vid) || /USB/i.test(devId);
            ports.push({
              comPort,
              port: comPort,
              name: name.replace(/\s*\(COM\d+\)/i, '').trim(),
              vid,
              pid,
              instanceId: devId,
              isUsb,
              isFnirsi: isIps3608Fnirsi(vid, pid, devId),
              isOpenDws: isOpenDwsFnirsi(vid, pid, devId),
              is2c23t: is2c23tFnirsi(vid, pid),
              isKnownUsb: vid ? KNOWN_USB_VIDS.has(vid) : false
            });
          }
          ports.sort(comparePorts);
          resolve(ports);
        } catch (_e) {
          resolve([]);
        }
      }
    );
  });
}

async function listAllAvailablePorts(preferredPort = 'AUTO') {
  if (process.platform !== 'win32') {
    return { ports: [], autoPort: null, preferredPort: normalizePreferredPort(preferredPort) };
  }

  const [regActive, usbMap] = await Promise.all([
    listActivePortsFromRegistry(),
    listUsbPortMetaFromRegistry()
  ]);

  let ports = Array.isArray(regActive) ? buildPortEntries(regActive, usbMap) : [];

  // Fallback to PowerShell only when reg.exe is unavailable or active ports lack USB metadata
  const needsFallback =
    regActive === null ||
    (ports.length > 0 && !ports.some((p) => p.isFnirsi || p.isKnownUsb));

  if (needsFallback) {
    const psPorts = await listPortsViaPowerShell(10000);
    if (psPorts.length > 0) {
      const merged = new Map();
      for (const p of ports) merged.set(p.comPort, p);
      for (const p of psPorts) {
        const prev = merged.get(p.comPort);
        if (!prev || comparePorts(p, prev) < 0) {
          merged.set(p.comPort, p);
        }
      }
      ports = [...merged.values()].sort(comparePorts);
    }
  }

  return {
    ports,
    autoPort: pickTargetPort({ ports, preferredPort: 'AUTO' }),
    preferredPort: normalizePreferredPort(preferredPort)
  };
}

async function detectTargetPort(preferredPort = 'AUTO') {
  const pref = normalizePreferredPort(preferredPort);
  if (process.platform !== 'win32') return null;

  if (pref !== 'AUTO') {
    const regActive = await listActivePortsFromRegistry();
    if (Array.isArray(regActive)) {
      return regActive.includes(pref) ? pref : null;
    }
    const psPorts = await listPortsViaPowerShell(10000);
    return pickTargetPort({ ports: psPorts, preferredPort: pref });
  }

  const { ports, autoPort } = await listAllAvailablePorts('AUTO');
  return autoPort || pickTargetPort({ ports, preferredPort: 'AUTO' });
}

module.exports = {
  FNIRSI_VID,
  FNIRSI_2C23T_PID,
  KNOWN_USB_VIDS,
  isOpenDwsSerial,
  isOpenDwsFnirsi,
  is2c23tFnirsi,
  isIps3608Fnirsi,
  parseServiceEnumInstances,
  comparePorts,
  sortComPorts,
  normalizePreferredPort,
  parseSerialCommOutput,
  parseUsbPortMap,
  buildPortEntries,
  pickTargetPort,
  listUsbPortMetaFromRegistry,
  listAllAvailablePorts,
  detectTargetPort
};
