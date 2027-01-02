// P3 (R08): the profile context on the window (Windows) and in the data layer (iPhone).
// Every scoped request carries the profile and its membership version. A response from an older generation is never
// delivered (switching A to B and back to A can't show A's old results), and a request the
// main process refused because membership changed tells the window to reload.
export type ProfileRef = { profile_id: number; version: number };
export const PROFILE_CHANGED = 'PROFILE_CHANGED';

export function profileGate(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>) {
  let profile: ProfileRef | null = null;
  let generation = 0;
  const changed = new Set<() => void>();
  const never = <T,>() => new Promise<T>(() => {});
  return {
    set(ref: ProfileRef) {
      profile = { profile_id: ref.profile_id, version: ref.version };
      generation++;
    },
    onChanged(fn: () => void) {
      changed.add(fn);
      return () => void changed.delete(fn);
    },
    scoped<T>(channel: string, ...args: unknown[]): Promise<T> {
      if (!profile) return never<T>();
      const g = generation;
      return (invoke(channel, { ...profile }, ...args) as Promise<T>).then(
        (r) => (g === generation ? r : never<T>()),
        (e: unknown) => {
          if (g !== generation) return never<T>();
          if (e instanceof Error && e.message.includes(PROFILE_CHANGED)) {
            changed.forEach((fn) => fn());
            return never<T>();
          }
          throw e;
        });
    },
  };
}
