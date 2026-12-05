import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const RELEASES = "https://github.com/the-dreaming/hecate/releases/download";
const MAX_BINARY_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const git = promisify(execFile);

export interface BridgeInstall {
  executable: string;
  assetUrl?: string;
  installed(): Promise<boolean>;
  install(signal?: AbortSignal): Promise<void>;
}

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export async function releaseTag(packageDirectory: string): Promise<string> {
  const local = await git("git", ["describe", "--tags", "--exact-match", "--match", "v[0-9]*", "HEAD"], {
    cwd: packageDirectory, timeout: 5_000,
  }).catch(() => ({ stdout: "" }));
  const localTag = local.stdout.trim();
  if (RELEASE_TAG.test(localTag)) return localTag;

  // Pi's branch installs may omit tag objects even when the branch points at a release commit.
  const head = (await git("git", ["rev-parse", "HEAD"], {
    cwd: packageDirectory, timeout: 5_000,
  })).stdout.trim();
  const remote = await git("git", ["ls-remote", "--tags", "origin"], {
    cwd: packageDirectory, timeout: 15_000,
  }).catch(() => ({ stdout: "" }));
  for (const line of remote.stdout.split(/\r?\n/)) {
    const match = /^(\S+)\s+refs\/tags\/(v[^\s]+)\^\{\}$/.exec(line);
    if (match && match[1] === head && RELEASE_TAG.test(match[2])) return match[2];
  }
  throw new Error("No release tag found for this Hecate checkout. Install a tagged GitHub release with a Hecate helper.");
}

async function releaseFile(url: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const downloadSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, { signal: downloadSignal });
    if (!response.ok || !response.body) throw new Error(`Cannot download ${url} (HTTP ${response.status}).`);
    reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > limit) throw new Error(`Release file exceeds the download size limit: ${url}`);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) {
      throw new Error(`Timed out downloading Hecate release file after ${DOWNLOAD_TIMEOUT_MS / 60_000} minutes: ${url}`, { cause: error });
    }
    throw error;
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

export async function installVerifiedBinary(directory: string, name: string, url: string, signal?: AbortSignal): Promise<void> {
  const manifest = (await releaseFile(`${url}/checksums.txt`, 16_384, signal)).toString("utf8");
  const entries = manifest.split(/\r?\n/).flatMap(line => {
    const match = /^([a-f0-9]{64}) [ *](\S+)$/.exec(line);
    return match?.[2] === name ? [match[1]] : [];
  });
  if (entries.length !== 1) throw new Error(`Expected one SHA-256 checksum for ${name}.`);
  const binary = await releaseFile(`${url}/${name}`, MAX_BINARY_BYTES, signal);
  if (createHash("sha256").update(binary).digest("hex") !== entries[0]) {
    throw new Error(`SHA-256 mismatch for ${name}; the helper was not installed.`);
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, binary, { mode: 0o700, flag: "wx", signal });
    signal?.throwIfAborted();
    await rename(temporary, join(directory, name));
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function resolveBridgeInstall(packageDirectory: string, dataDirectory: string): Promise<BridgeInstall> {
  const custom = process.env.HECATE_DECIDER_PATH;
  if (custom) {
    if (!isAbsolute(custom)) throw new Error("HECATE_DECIDER_PATH must be an absolute path.");
    return {
      executable: custom,
      installed: () => access(custom, constants.X_OK).then(() => true, () => false),
      async install() { throw new Error("HECATE_DECIDER_PATH does not point to an executable."); },
    };
  }
  const { platform, arch } = process;
  if (!(platform === "darwin" || platform === "linux") || !(arch === "x64" || arch === "arm64")) {
    throw new Error(`No Hecate helper is published for ${platform}/${arch}.`);
  }
  const name = `hecate-decider-${platform}-${arch}`;
  const tag = await releaseTag(packageDirectory);
  const directory = join(dataDirectory, "bin", tag);
  const executable = join(directory, name);
  const url = `${RELEASES}/${tag}`;
  return {
    executable,
    assetUrl: `${url}/${name}`,
    installed: () => access(executable, constants.X_OK).then(() => true, () => false),
    install: signal => installVerifiedBinary(directory, name, url, signal),
  };
}
