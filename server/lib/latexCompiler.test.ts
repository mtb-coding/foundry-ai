import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLatexEngineArgs, buildSafeLatexEnv } from './latexCompiler';

test('buildSafeLatexEnv strips host secrets while retaining TeX runtime variables and paranoid flags', () => {
  const env = buildSafeLatexEnv({
    PATH: '/usr/bin:/usr/local/bin',
    HOME: '/home/tester',
    TEXMFHOME: '/home/tester/texmf',
    AWS_SECRET_ACCESS_KEY: 'super-secret',
    FOUNDRY_TOKEN: 'deadbeef',
    DATABASE_URL: 'postgres://user:pass@host/db',
  });

  assert.equal(env.PATH, '/usr/bin:/usr/local/bin');
  assert.equal(env.HOME, '/home/tester');
  assert.equal(env.TEXMFHOME, '/home/tester/texmf');
  assert.equal(env.openin_any, 'p');
  assert.equal(env.openout_any, 'p');
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.FOUNDRY_TOKEN, undefined);
  assert.equal(env.DATABASE_URL, undefined);
});

test('buildLatexEngineArgs passes --untrusted for tectonic and -no-shell-escape for TeX Live engines', () => {
  const tectonicArgs = buildLatexEngineArgs('tectonic', '/tmp/work', '/tmp/work/document.tex');
  assert.ok(tectonicArgs.includes('--untrusted'));

  const pdflatexArgs = buildLatexEngineArgs('pdflatex', '/tmp/work', '/tmp/work/document.tex');
  assert.ok(pdflatexArgs.includes('-no-shell-escape'));
});
