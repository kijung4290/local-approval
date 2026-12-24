import { execFile } from 'node:child_process';

const ruleName = '전자결재 보관 PC';
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
const run = (script, timeout) => new Promise((resolve) => {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)], { windowsHide: true, timeout }, (error, stdout) => resolve({ ok: !error, text: String(stdout).trim() }));
});

// 이 프로그램이 다른 PC의 연결을 받을 수 있게 되어 있는지 확인한다.
export async function firewallReady(program = process.execPath) {
  const { text } = await run(`$r = Get-NetFirewallRule -DisplayName ${quote(ruleName)} -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' }
    if ($r -and (@($r | Get-NetFirewallApplicationFilter).Program -contains ${quote(program)})) { 'yes' } else { 'no' }`, 20000);
  return text === 'yes';
}

// 같은 망(LocalSubnet)에서 오는 연결만 허용하는 규칙을 만든다. 관리자 확인 창은 Windows가 띄운다.
export async function openFirewall(program = process.execPath) {
  const inner = `$p = ${quote(program)}
    Get-NetFirewallApplicationFilter -Program $p -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object Direction -eq 'Inbound' | Remove-NetFirewallRule
    Get-NetFirewallRule -DisplayName ${quote(ruleName)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName ${quote(ruleName)} -Direction Inbound -Action Allow -Program $p -RemoteAddress LocalSubnet -Profile Any | Out-Null`;
  await run(`Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(inner)}'`, 180000);
  return firewallReady(program);
}
