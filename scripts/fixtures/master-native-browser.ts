// Browser-only mock; exposes no native bridge, files, authentication, provider or model.
export const invoke = (command: string, args?: unknown) => (window as any).masterFixture.invoke(command, args || {});
export const open = (options: unknown) => invoke('fixture:open', { options });
export const save = async () => null;
export const confirm = async () => false;
export function getCurrentWebview() { return { onDragDropEvent: async () => () => {} }; }
