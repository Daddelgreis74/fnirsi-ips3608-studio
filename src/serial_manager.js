// FNIRSI IPS3608 Studio - Native Windows Serial Manager
// Fast registry-based COM port detection and full-duplex .NET SerialPort worker for binary USB-CDC communication

const { spawn } = require('child_process');
const {
  listAllAvailablePorts,
  detectTargetPort,
  normalizePreferredPort
} = require('./serial_ports');

class SerialManager {
  static isValidComPort(portName) {
    return /^COM\d+$/i.test(String(portName || '').trim());
  }

  constructor() {
    this.worker = null;
    this.connected = false;
    this.currentPort = null;
    this.preferredPort = 'AUTO';
    this.onDataCallback = null;
    this.onStatusCallback = null;
    this._scanPromise = null;
    this._listPromise = null;
    this._connecting = false;
  }

  setPreferredPort(port) {
    this.preferredPort = normalizePreferredPort(port);
    return this.preferredPort;
  }

  getPreferredPort() {
    return this.preferredPort;
  }

  listPorts() {
    if (this._listPromise) return this._listPromise;
    this._listPromise = listAllAvailablePorts(this.preferredPort)
      .catch(() => ({ ports: [], autoPort: null, preferredPort: this.preferredPort }))
      .finally(() => {
        this._listPromise = null;
      });
    return this._listPromise;
  }

  scanPorts() {
    if (this._scanPromise) return this._scanPromise;
    this._scanPromise = this.listPorts()
      .then((res) => (res && Array.isArray(res.ports) ? res.ports : []))
      .catch(() => [])
      .finally(() => {
        this._scanPromise = null;
      });
    return this._scanPromise;
  }

  async autoConnect(onData, onStatus) {
    if (this.connected || this._connecting || this.worker) {
      return null;
    }
    this._connecting = true;
    try {
      const targetPort = await detectTargetPort(this.preferredPort);
      if (!targetPort) {
        this._connecting = false;
        return null;
      }
      this.connect(targetPort, onData, onStatus);
      return targetPort;
    } catch (err) {
      this._connecting = false;
      throw err;
    }
  }

  connect(portName, onData, onStatus) {
    if (this.worker) {
      this.disconnect();
    }

    const cleanPort = String(portName || '').trim().toUpperCase();
    if (!SerialManager.isValidComPort(cleanPort)) {
      this._connecting = false;
      if (onStatus) onStatus({ connected: false, port: null, error: 'Invalid COM port' });
      return;
    }

    this._connecting = true;
    this.onDataCallback = onData;
    this.onStatusCallback = onStatus;
    this.currentPort = cleanPort;

    const psScript = [
      "$ProgressPreference = 'SilentlyContinue'",
      "$ErrorActionPreference = 'Stop'",
      "$port = $null",
      "$psIn = $null",
      "$rs = $null",
      "$running = [ref]$true",
      "try {",
      `  $port = New-Object System.IO.Ports.SerialPort '${cleanPort}', 115200, 'None', 8, 'One'`,
      "  $port.DtrEnable = $true",
      "  $port.RtsEnable = $false",
      "  $port.ReadTimeout = 25",
      "  $port.WriteTimeout = 1000",
      "  $port.Open()",
      `  [Console]::WriteLine('[CONNECTED]:${cleanPort}')`,
      "  [Console]::Out.Flush()",
      "  $queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()",
      "  $rs = [runspacefactory]::CreateRunspace()",
      "  $rs.Open()",
      "  $psIn = [powershell]::Create()",
      "  $psIn.Runspace = $rs",
      "  [void]$psIn.AddScript({",
      "    param($q, $run)",
      "    while ($run.Value) {",
      "      try {",
      "        $line = [Console]::In.ReadLine()",
      "        if ($null -eq $line) { $q.Enqueue('QUIT'); break }",
      "        $q.Enqueue($line)",
      "        if ($line.Trim() -eq 'QUIT') { break }",
      "      } catch {",
      "        $q.Enqueue('QUIT')",
      "        break",
      "      }",
      "    }",
      "  }).AddArgument($queue).AddArgument($running)",
      "  [void]$psIn.BeginInvoke()",
      "  $buf = New-Object byte[] 512",
      "  while ($running.Value -and $port.IsOpen) {",
      "    $cmd = $null",
      "    while ($queue.TryDequeue([ref]$cmd)) {",
      "      $hex = $cmd.Trim()",
      "      if ($hex -eq 'QUIT') { $running.Value = $false; break }",
      "      if ($hex.Length -ge 2 -and ($hex.Length % 2 -eq 0)) {",
      "        try {",
      "          $bytes = New-Object byte[] ($hex.Length / 2)",
      "          for ($i = 0; $i -lt $bytes.Length; $i++) {",
      "            $bytes[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16)",
      "          }",
      "          $port.Write($bytes, 0, $bytes.Length)",
      "        } catch {",
      "          [Console]::WriteLine('[ERR_TX]:' + $_.Exception.Message)",
      "          [Console]::Out.Flush()",
      "          $running.Value = $false",
      "          break",
      "        }",
      "      }",
      "    }",
      "    if (-not $running.Value) { break }",
      "    try {",
      "      $n = $port.Read($buf, 0, $buf.Length)",
      "      if ($n -gt 0) {",
      "        [Console]::WriteLine('[RX]:' + [BitConverter]::ToString($buf, 0, $n).Replace('-', ''))",
      "        [Console]::Out.Flush()",
      "      }",
      "    } catch [System.TimeoutException] {",
      "    } catch {",
      "      [Console]::WriteLine('[ERR_RX]:' + $_.Exception.Message)",
      "      [Console]::Out.Flush()",
      "      break",
      "    }",
      "  }",
      "} catch {",
      "  [Console]::WriteLine('[ERR_OPEN]:' + $_.Exception.Message)",
      "  [Console]::Out.Flush()",
      "} finally {",
      "  $running.Value = $false",
      "  if ($port -ne $null) {",
      "    try { if ($port.IsOpen) { $port.Close() } } catch {}",
      "    try { $port.Dispose() } catch {}",
      "  }",
      "  if ($psIn -ne $null) { try { $psIn.Dispose() } catch {} }",
      "  if ($rs -ne $null) { try { $rs.Close(); $rs.Dispose() } catch {} }",
      "  [Console]::WriteLine('[DISCONNECTED]')",
      "  [Console]::Out.Flush()",
      "}"
    ].join('\n');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    try {
      const proc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      this.worker = proc;

      let lineBuffer = '';
      proc.stdout.on('data', (chunk) => {
        if (this.worker !== proc) return;
        lineBuffer += chunk.toString();
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop();

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          if (trimmed.startsWith('[CONNECTED]:')) {
            this._connecting = false;
            this.connected = true;
            const p = trimmed.substring(12);
            if (this.onStatusCallback) this.onStatusCallback({ connected: true, port: p });
          } else if (trimmed.startsWith('[RX]:')) {
            const hex = trimmed.substring(5);
            if (hex.length > 0 && this.onDataCallback) {
              const bytes = Array.from(Buffer.from(hex, 'hex'));
              this.onDataCallback(bytes);
            }
          } else if (trimmed.startsWith('[ERR_OPEN]:')) {
            const msg = trimmed.substring(11);
            this._connecting = false;
            this.connected = false;
            if (this.onStatusCallback) this.onStatusCallback({ connected: false, port: this.currentPort, error: msg });
          } else if (trimmed.startsWith('[ERR_RX]:') || trimmed.startsWith('[ERR_TX]:')) {
            console.warn('[SerialWorker]', trimmed);
          } else if (trimmed === '[DISCONNECTED]') {
            this._connecting = false;
            this.connected = false;
            this.worker = null;
            if (this.onStatusCallback) this.onStatusCallback({ connected: false, port: null });
          }
        }
      });

      proc.stderr.on('data', (data) => {
        if (this.worker !== proc) return;
        console.warn('[SerialWorker stderr]:', data.toString());
      });

      proc.on('exit', () => {
        if (this.worker !== proc) return;
        const wasConnected = this.connected;
        this._connecting = false;
        this.connected = false;
        this.worker = null;
        if (wasConnected && this.onStatusCallback) {
          this.onStatusCallback({ connected: false, port: null });
        }
      });
    } catch (e) {
      this._connecting = false;
      this.connected = false;
      this.worker = null;
      if (this.onStatusCallback) this.onStatusCallback({ connected: false, port: null, error: e.message });
    }
  }

  send(bytes) {
    if (!this.worker || !this.connected || !this.worker.stdin.writable) return false;
    try {
      const hex = Buffer.from(bytes).toString('hex').toUpperCase();
      this.worker.stdin.write(hex + '\n');
      return true;
    } catch (e) {
      return false;
    }
  }

  disconnect() {
    this._connecting = false;
    this.connected = false;
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      try {
        if (w.stdin.writable) w.stdin.write('QUIT\n');
      } catch (e) {}
      setTimeout(() => {
        try { w.kill(); } catch (e) {}
      }, 250);
    }
    this.currentPort = null;
  }
}

module.exports = SerialManager;
