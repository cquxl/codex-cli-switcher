import { ensureAccountConfig } from './account-config.js';
import { copyFileAtomic, pathExists, readTextIfExists, removePathIfExists, writeJsonAtomic } from './fs.js';
import { runCodexLogin, resolveCodexCommand } from './codex-bin.js';
import { accountAuthPath, accountConfigPath, accountHome, accountMetaPath } from './paths.js';
import { loadState, removeAccountFromState, saveState, type AppState } from './state.js';
import { ensureAppLayout } from './runtime.js';

export type LoginRunner = (accountHome: string) => Promise<void>;
export type AddAccountOptions = {
  runLogin?: LoginRunner;
  configPath?: string;
  authPath?: string;
};

type AccountMeta = {
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
};

function assertAccountName(name: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error('Account names may only contain letters, numbers, dot, underscore, and dash');
  }
}

async function writeAccountMeta(appHome: string, name: string, partial: Partial<AccountMeta>): Promise<void> {
  const existing: AccountMeta = {
    name,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    ...partial
  };

  await writeJsonAtomic(accountMetaPath(appHome, name), existing);
}

function ensurePreferredAccountForFirstEntry(state: AppState, name: string): void {
  if (state.accounts.length === 1 && state.preferredAccountName === null) {
    state.preferredAccountName = name;
  }
}

function normalizeAddAccountOptions(options?: LoginRunner | AddAccountOptions): AddAccountOptions {
  if (!options) {
    return {};
  }

  if (typeof options === 'function') {
    return {
      runLogin: options
    };
  }

  return options;
}

export async function addAccount(
  appHome: string,
  name: string,
  options?: LoginRunner | AddAccountOptions
): Promise<void> {
  assertAccountName(name);
  await ensureAppLayout(appHome);
  const normalizedOptions = normalizeAddAccountOptions(options);
  const runLogin =
    normalizedOptions.runLogin ??
    (async (accountDir: string) => {
      await runCodexLogin({
        accountHome: accountDir,
        cwd: process.cwd(),
        codexCommand: resolveCodexCommand(process.env)
      });
    });

  const state = await loadState(appHome);
  if (state.accounts.includes(name)) {
    throw new Error(`Account "${name}" already exists`);
  }

  const targetHome = accountHome(appHome, name);

  try {
    if (normalizedOptions.configPath) {
      await copyFileAtomic(normalizedOptions.configPath, accountConfigPath(appHome, name));
    }

    await ensureAccountConfig(appHome, name);

    const authPath = accountAuthPath(appHome, name);
    if (normalizedOptions.authPath) {
      await copyFileAtomic(normalizedOptions.authPath, authPath);
    }

    if (!(await pathExists(authPath))) {
      await runLogin(targetHome);
    }

    const authFile = await import('node:fs/promises').then((fs) => fs.readFile(authPath, 'utf8')).catch(() => null);
    if (!authFile?.trim()) {
      throw new Error(`Login completed but no auth.json was written for account "${name}"`);
    }

    state.accounts.push(name);
    if (state.currentIndex === null) {
      state.currentIndex = 0;
    }
    ensurePreferredAccountForFirstEntry(state, name);
    await saveState(appHome, state);
    await writeAccountMeta(appHome, name, { name });
  } catch (error) {
    await removePathIfExists(targetHome);
    throw error;
  }
}

export async function removeAccount(appHome: string, name: string): Promise<void> {
  await ensureAppLayout(appHome);
  const state = await loadState(appHome);
  if (!state.accounts.includes(name)) {
    throw new Error(`Account "${name}" does not exist`);
  }

  await removePathIfExists(accountHome(appHome, name));
  await saveState(appHome, removeAccountFromState(state, name));
}

export async function setPreferredAccount(appHome: string, name: string): Promise<void> {
  await ensureAppLayout(appHome);
  const state = await loadState(appHome);
  if (!state.accounts.includes(name)) {
    throw new Error(`Account "${name}" does not exist`);
  }

  state.preferredAccountName = name;
  await saveState(appHome, state);
}

export async function activateAccount(appHome: string, codexHome: string, name?: string): Promise<string> {
  await ensureAppLayout(appHome);
  const state = await loadState(appHome);
  if (state.accounts.length === 0) {
    throw new Error('No accounts configured. Use `codex-auto add <name>` first.');
  }

  const accountName = name ?? state.accounts[state.currentIndex ?? 0] ?? state.accounts[0];
  const index = state.accounts.indexOf(accountName);
  if (index === -1) {
    throw new Error(`Account "${accountName}" does not exist`);
  }

  const sourceAuthPath = accountAuthPath(appHome, accountName);
  const authText = await readTextIfExists(sourceAuthPath);
  if (!authText?.trim()) {
    throw new Error(`Missing auth.json for account "${accountName}"`);
  }

  await copyFileAtomic(sourceAuthPath, `${codexHome}/auth.json`);
  await stopCodexAppServers();
  state.currentIndex = index;
  state.preferredAccountName = accountName;
  await saveState(appHome, state);
  await markAccountUsed(appHome, accountName);
  return accountName;
}

async function stopCodexAppServers(): Promise<void> {
  if (typeof process.getuid !== 'function') {
    return;
  }

  const currentUid = process.getuid();
  const output = await import('node:child_process')
    .then(({ execFile }) =>
      new Promise<string>((resolve) => {
        execFile('ps', ['-eo', 'pid=,uid=,command='], { encoding: 'utf8' }, (_error, stdout) => {
          resolve(stdout);
        });
      })
    )
    .catch(() => '');

  const pids = output
    .split('\n')
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (!match) {
        return null;
      }
      const [, pidText, uidText, command] = match;
      const pid = Number(pidText);
      const uid = Number(uidText);
      if (!Number.isInteger(pid) || uid !== currentUid || pid === process.pid) {
        return null;
      }
      if (!command.includes('codex') || !command.includes('app-server')) {
        return null;
      }
      return pid;
    })
    .filter((pid): pid is number => pid !== null);

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // The process may have already exited.
    }
  }
}

export async function bootstrapDefaultAccount(appHome: string, codexHome: string): Promise<boolean> {
  await ensureAppLayout(appHome);
  const state = await loadState(appHome);
  if (state.accounts.length > 0) {
    return false;
  }

  const sourceAuthPath = `${codexHome}/auth.json`;
  const sourceConfigPath = `${codexHome}/config.toml`;
  const authText = await readTextIfExists(sourceAuthPath);
  if (!authText?.trim()) {
    return false;
  }

  const targetHome = accountHome(appHome, 'default');
  try {
    await copyFileAtomic(sourceAuthPath, accountAuthPath(appHome, 'default'));
    if (await pathExists(sourceConfigPath)) {
      await copyFileAtomic(sourceConfigPath, accountConfigPath(appHome, 'default'));
    }
    await ensureAccountConfig(appHome, 'default');

    state.accounts = ['default'];
    state.currentIndex = 0;
    state.preferredAccountName = 'default';
    await saveState(appHome, state);
    await writeAccountMeta(appHome, 'default', { name: 'default' });
    return true;
  } catch (error) {
    await removePathIfExists(targetHome);
    throw error;
  }
}

export function renderAccountList(state: AppState): string {
  if (state.accounts.length === 0) {
    return 'No accounts configured. Use `codex-auto add <name>` first.';
  }

  return state.accounts
    .map((account, index) => {
      const marker = state.currentIndex === index ? '*' : ' ';
      const labels: string[] = [];
      const retryAvailability = state.retryAvailabilityByAccount?.[account];
      if (retryAvailability) {
        labels.push(`retry at ${retryAvailability.displayText}`);
      }
      const suffix = labels.length > 0 ? ` (${labels.join(', ')})` : '';
      return `${marker} ${account}${suffix}`;
    })
    .join('\n');
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const [, payload] = token.split('.');
  if (!payload) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function emailFromPayload(payload: Record<string, unknown>): string | null {
  if (typeof payload.email === 'string' && payload.email.trim()) {
    return payload.email;
  }

  const profile = payload['https://api.openai.com/profile'];
  if (profile && typeof profile === 'object' && 'email' in profile) {
    const email = (profile as { email?: unknown }).email;
    if (typeof email === 'string' && email.trim()) {
      return email;
    }
  }

  return null;
}

export async function readAccountEmail(appHome: string, name: string): Promise<string | null> {
  const authText = await readTextIfExists(accountAuthPath(appHome, name));
  if (!authText?.trim()) {
    return null;
  }

  try {
    const auth = JSON.parse(authText) as {
      tokens?: { id_token?: unknown };
      id_token?: unknown;
      idToken?: unknown;
    };
    const token = auth.tokens?.id_token ?? auth.id_token ?? auth.idToken;
    if (typeof token !== 'string') {
      return null;
    }

    const payload = decodeJwtPayload(token);
    return payload ? emailFromPayload(payload) : null;
  } catch {
    return null;
  }
}

export async function renderAccountListWithDetails(appHome: string, state: AppState): Promise<string> {
  if (state.accounts.length === 0) {
    return 'No accounts configured. Use `codex-auto add <name>` first.';
  }

  const emails = await Promise.all(state.accounts.map((account) => readAccountEmail(appHome, account)));

  return state.accounts
    .map((account, index) => {
      const marker = state.currentIndex === index ? '*' : ' ';
      const labels: string[] = [];
      const email = emails[index];
      if (email) {
        labels.push(email);
      } else {
        labels.push('email unknown');
      }
      const retryAvailability = state.retryAvailabilityByAccount?.[account];
      if (retryAvailability) {
        labels.push(`retry at ${retryAvailability.displayText}`);
      }
      return `${marker} ${account} (${labels.join(', ')})`;
    })
    .join('\n');
}

export async function markAccountUsed(appHome: string, name: string): Promise<void> {
  await writeAccountMeta(appHome, name, {
    name,
    lastUsedAt: new Date().toISOString()
  });
}
