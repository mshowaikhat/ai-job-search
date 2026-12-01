// Runs a Windows PowerShell 5.1 script. Values reach the script only through
// environment variables, never by splicing them into its text. 5.1, not pwsh:
// only it projects the WinRT types the toast needs.
export interface PsResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunPowerShell = (script: string, env?: Record<string, string>) => Promise<PsResult>;

export const runPowerShell: RunPowerShell = async (script, env = {}) => {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    windowsHide: true,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
};
