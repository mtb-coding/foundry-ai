export interface DiskMirrorResult {
  ok: boolean;
  error?: string;
}

export interface DiskMirrorFailure {
  root: string;
  path: string;
  action: 'save' | 'delete';
  error: string;
}

export interface DiskMirrorDeps {
  write: (root: string, path: string, content: string) => Promise<DiskMirrorResult>;
  remove: (root: string, path: string) => Promise<DiskMirrorResult>;
  /** Receives every failure that is still unresolved. Empty when all files are in sync. */
  onFailuresChange: (failures: DiskMirrorFailure[]) => void;
}

export interface DiskMirror {
  write: (root: string, path: string, content: string) => Promise<DiskMirrorResult>;
  remove: (root: string, path: string) => Promise<DiskMirrorResult>;
  /** Resolves once every write and delete queued so far has finished. */
  settled: () => Promise<void>;
  clearFailures: () => void;
}

/**
 * Mirrors workspace edits to the linked folder. Operations on the same file run in order,
 * and failures stay reported until a later operation on that file succeeds.
 */
export function createDiskMirror(deps: DiskMirrorDeps): DiskMirror {
  const chains = new Map<string, Promise<DiskMirrorResult>>();
  const failures = new Map<string, DiskMirrorFailure>();

  const publish = () => deps.onFailuresChange(Array.from(failures.values()));

  const enqueue = (
    root: string,
    path: string,
    action: DiskMirrorFailure['action'],
    run: () => Promise<DiskMirrorResult>
  ): Promise<DiskMirrorResult> => {
    const key = `${root}\n${path}`;
    const previous = chains.get(key) ?? Promise.resolve({ ok: true });
    const next = previous.then(async () => {
      let result: DiskMirrorResult;
      try {
        result = await run();
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : undefined };
      }
      if (!result.ok) {
        failures.set(key, { root, path, action, error: result.error || 'Unknown error' });
        publish();
      } else if (failures.delete(key)) {
        publish();
      }
      return result;
    });
    chains.set(key, next);
    void next.then(() => {
      if (chains.get(key) === next) chains.delete(key);
    });
    return next;
  };

  return {
    write: (root, path, content) =>
      enqueue(root, path, 'save', () => deps.write(root, path, content)),
    remove: (root, path) => enqueue(root, path, 'delete', () => deps.remove(root, path)),
    settled: async () => {
      await Promise.all(Array.from(chains.values()));
    },
    clearFailures: () => {
      if (failures.size === 0) return;
      failures.clear();
      publish();
    },
  };
}
