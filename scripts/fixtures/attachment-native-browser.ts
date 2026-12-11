// Browser-only IPC fixture. No native picker, native drop, provider or storage acceptance.
export const invoke = (command: string, args: unknown) => (window as any).attachmentFixture.invoke(command, args);
export const open = (options: unknown) => (window as any).attachmentFixture.invoke('plugin:dialog|open', { options });
export function getCurrentWebview() { return { onDragDropEvent: async (callback: unknown) => {
  const fixture = (window as any).attachmentFixture;
  fixture.drop = callback;
  return () => { if (fixture.drop === callback) fixture.drop = undefined; };
} }; }
