import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePythonScriptSafety,
  clampPythonTimeoutMs,
  detectPythonRuntime,
  runPythonScript,
} from './pythonRunner';

test('analyzePythonScriptSafety permits math, data analysis, matplotlib, and SVG generation scripts', () => {
  assert.equal(
    analyzePythonScriptSafety(`
import math
import statistics
data = [12, 18, 25, 31, 40]
print("mean:", statistics.mean(data), "sqrt:", math.sqrt(sum(data)))
`).safe,
    true
  );

  assert.equal(
    analyzePythonScriptSafety(`
import numpy as np
import matplotlib.pyplot as plt
x = np.linspace(-10, 10, 200)
plt.plot(x, np.sin(x) / x)
plt.title("subprocess & socket benchmark comparison")
plt.savefig("sinc.png")
`).safe,
    true
  );

  assert.equal(
    analyzePythonScriptSafety(`
svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#111"/></svg>'
with open("chart.svg", "w") as f:
    f.write(svg)
`).safe,
    true
  );

  assert.equal(
    analyzePythonScriptSafety(`
import re
import sympy as sp
import pandas as pd
from scipy import optimize
pat = re.compile(r"\\d+")
x = sp.Symbol("x")
print(sp.solve(3*x**2 - 14*x + 3, x))
df = pd.DataFrame({"x": [1, 2, 3]})
print(df.describe(), optimize.minimize_scalar(lambda t: (t - 2)**2).x, pat.findall("a1b2"))
`).safe,
    true
  );
});

test('analyzePythonScriptSafety blocks shell, network, destructive OS, reflection, and path traversal scripts', () => {
  const unsafeSamples = [
    'import subprocess\nsubprocess.run(["ls"])',
    'from urllib.request import urlopen\nurlopen("https://example.com")',
    'import requests\nrequests.get("https://example.com")',
    'import socket\nsocket.create_connection(("1.1.1.1", 80))',
    'import os\nos.system("whoami")',
    'import os\nprint(os.environ)',
    'import shutil\nshutil.rmtree(".")',
    'import ctypes\nctypes.CDLL(None)',
    '__import__("os").system("id")',
    'eval("1+1")',
    'compile("1+1", "<x>", "eval")',
    'x = ().__class__.__base__.__subclasses__()',
    'open("/etc/passwd").read()',
    'open("../secret.env").read()',
    'open("C:\\\\Windows\\\\win.ini").read()',
    'from pathlib import Path\nPath.home() / ".ssh/id_rsa"',
    'import os.path\nos.path.expanduser("~/.bashrc")',
    'from pathlib import Path\nPath(".").parent.iterdir()',
    'import sys\nsys.modules["os"]',
    'import os\ngetattr(os, "sys" + "tem")("id")',
  ];

  for (const sample of unsafeSamples) {
    const res = analyzePythonScriptSafety(sample);
    assert.equal(res.safe, false, `Expected unsafe sample to be blocked: ${sample}`);
    assert.ok(res.reason && res.reason.length > 0);
  }
});

test('clampPythonTimeoutMs enforces 1s-30s bounds with 15s default', () => {
  assert.equal(clampPythonTimeoutMs(undefined), 15_000);
  assert.equal(clampPythonTimeoutMs(0), 15_000);
  assert.equal(clampPythonTimeoutMs(0.2), 1_000);
  assert.equal(clampPythonTimeoutMs(10), 10_000);
  assert.equal(clampPythonTimeoutMs(999), 30_000);
});

test('runPythonScript executes fast computation and captures generated SVG and PNG files cleanly', async () => {
  const runtime = detectPythonRuntime();
  assert.equal(runtime.available, true, 'Expected Python 3 in test environment');

  const calc = await runPythonScript('print(sum(i * i for i in range(1, 101)))');
  assert.equal(calc.ok, true);
  assert.equal(calc.exitCode, 0);
  assert.equal(calc.stdout.trim(), '338350');
  assert.equal(calc.files.length, 0);

  // Test SVG chart capture + XSS sanitization + PNG binary capture in one script
  const chart = await runPythonScript(`
import base64

svg = '''<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">
  <script>alert(1)</script>
  <rect width="320" height="180" fill="#0f172a"/>
  <polyline points="20,150 120,90 220,110 300,30" fill="none" stroke="#38bdf8" stroke-width="3"/>
</svg>'''
with open("trend.svg", "w", encoding="utf-8") as f:
    f.write(svg)

# 1x1 transparent PNG
png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
with open("pixel.png", "wb") as f:
    f.write(base64.b64decode(png_b64))

print("Generated charts")
`);
  assert.equal(chart.ok, true);
  assert.equal(chart.stdout.trim(), 'Generated charts');
  assert.equal(chart.files.length, 2);

  const png = chart.files.find((f) => f.name === 'pixel.png');
  const svg = chart.files.find((f) => f.name === 'trend.svg');
  assert.ok(png && png.kind === 'image' && png.mimeType === 'image/png' && png.base64);
  assert.ok(svg && svg.kind === 'text' && svg.mimeType === 'image/svg+xml' && svg.textContent);
  assert.doesNotMatch(svg.textContent || '', /<script/i);
});

test('runPythonScript enforces timeout and blocks unsafe scripts without spawning Python', async () => {
  const blocked = await runPythonScript('import subprocess\nsubprocess.run(["echo", "hi"])');
  assert.equal(blocked.ok, false);
  assert.ok(blocked.blockedReason);

  const timedOut = await runPythonScript('while True:\n    pass', { timeoutSec: 1 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);
  assert.match(timedOut.stderr, /timed out/i);
});

test('runPythonScript stages read-only input files into cwd, excludes them from output files, and supports runtime refresh', async () => {
  const refreshed = detectPythonRuntime(true);
  assert.equal(refreshed.available, true);

  const res = await runPythonScript(
    `
import csv
total = 0
with open("sales.csv", "r", encoding="utf-8") as f:
    for row in csv.DictReader(f):
        total += int(row["amount"])
with open("summary.csv", "w", encoding="utf-8", newline="") as out:
    w = csv.writer(out)
    w.writerow(["metric", "value"])
    w.writerow(["total", total])
print("TOTAL:", total)
`,
    {
      files: {
        'sales.csv': 'item,amount\nWidget,120\nGadget,380\n',
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.stdout.trim(), 'TOTAL: 500');
  assert.deepEqual(res.stagedFiles, ['sales.csv']);
  assert.deepEqual(
    res.files.map((f) => f.name),
    ['summary.csv']
  );
  assert.match(res.files[0]?.textContent || '', /total,500/);
});
