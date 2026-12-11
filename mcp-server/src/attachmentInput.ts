// Wire validation shared by Pi/FCC RPC and the independent Claude Code CLI.
// These are bytes, never file paths or tool permissions.
export type InputImage = { type: "image"; mimeType: "image/png" | "image/jpeg"; data: string };
export function validateImages(value: unknown): InputImage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4) throw new Error("A message supports at most 4 images");
  let total = 0;
  return value.map((image) => {
    if (!image || image.type !== "image" || !["image/png", "image/jpeg"].includes(image.mimeType) || typeof image.data !== "string" || image.data.length > 1_398_104 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)) throw new Error("Invalid image content");
    const bytes = Buffer.from(image.data, "base64");
    total += bytes.length;
    if (!bytes.length || bytes.length > 1024 * 1024 || total > 3 * 1024 * 1024 || bytes.toString("base64") !== image.data) throw new Error("Image byte limit or encoding mismatch");
    if (image.mimeType === "image/png" ? !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : !(bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217)) throw new Error("Image signature mismatch");
    return { type: "image", mimeType: image.mimeType, data: image.data };
  });
}
export function claudeImageInput(message: string, images: InputImage[]) {
  return JSON.stringify({ type: "user", message: { role: "user", content: [...(message.length ? [{ type: "text", text: message }] : []), ...images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }))] } }) + "\n";
}
