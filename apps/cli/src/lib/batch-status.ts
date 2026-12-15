export type BatchStatusReader = (tranche: string, json: boolean) => Promise<string>

export async function printBatchStatus(read: BatchStatusReader, tranche: string, json: boolean): Promise<void> {
  console.log(await read(tranche, json))
}
