// Keep room assignment alongside the existing optional equipment properties.
const ROOM_KEY = "__room_id";

export function equipmentRoomId(item: { custom_fields: Record<string, string> | null }): string | null {
  return item.custom_fields?.[ROOM_KEY] || null;
}

export function sharedRooms(item: { custom_fields: Record<string, string> | null }): string[] {
  return (item.custom_fields?.__shared_rooms || "").split(",").filter(Boolean);
}

export function equipmentProperties(fields: Record<string, string> | null): Record<string, string> {
  return Object.fromEntries(Object.entries(fields || {}).filter(([key]) => key !== ROOM_KEY && key !== "__shared_rooms"));
}

export function equipmentFields(fields: { key: string; value: string }[], roomId: string, shared: string[] = []): Record<string, string> {
  const result = Object.fromEntries(fields.filter(field => field.key.trim() && field.key.trim() !== ROOM_KEY && field.key.trim() !== "__shared_rooms").map(field => [field.key.trim(), field.value]));
  return roomId ? { ...result, [ROOM_KEY]: roomId } : shared.length ? { ...result, __shared_rooms: shared.join(",") } : result;
}
