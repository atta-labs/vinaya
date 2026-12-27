/** `tranche` null: the batch over every plan. */
export type BatchStatusReader = (tranche: string | null, json: boolean) => Promise<string>

export async function printBatchStatus(read: BatchStatusReader, tranche: string | null, json: boolean): Promise<void> {
  console.log(await read(tranche, json))
}
