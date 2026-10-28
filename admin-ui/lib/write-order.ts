export type Order = { generation: number; seq: number }

export function readFollowsWrite(read: Order, write: Order | null): boolean {
  return write === null || read.generation > write.generation || (read.generation === write.generation && read.seq > write.seq)
}
