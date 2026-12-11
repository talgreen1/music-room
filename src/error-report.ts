export const ERROR_RETENTION = 7 * 86400000;
export interface RoomErrorReport { id: string; room: string; stage: string; createdAt: number; expiresAt: number; report: string }
export function validateRoomError(value: RoomErrorReport): RoomErrorReport {
  if (!value || Object.keys(value).some(key => !['id','room','stage','createdAt','expiresAt','report'].includes(key)) ||
    typeof value.id !== 'string' || !/^[a-f0-9]{32}$/.test(value.id) || typeof value.room !== 'string' || !/^\d{6}$/.test(value.room) || typeof value.stage !== 'string' || !value.stage.length || value.stage.length > 120 ||
    !Number.isFinite(value.createdAt) || value.createdAt <= 0 || value.expiresAt !== value.createdAt + ERROR_RETENTION ||
    typeof value.report !== 'string' || !value.report.length || value.report.length > 12000) throw new Error('Invalid room error report.');
  return { ...value };
}
