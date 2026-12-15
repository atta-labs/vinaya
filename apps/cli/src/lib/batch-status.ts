export async function readBatchStatus(tranche: string, json: boolean): Promise<string> {
  const { batchStatus } = await import('@harness/workflow/loops/dev-review/run-control/batch-status.js')
  return batchStatus(tranche, json)
}
