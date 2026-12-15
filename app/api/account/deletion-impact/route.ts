export async function GET() {
  return Response.json(
    {
      success: false,
      code: 'ACCOUNT_DELETION_NOT_AVAILABLE',
      error: 'Account deletion impact is not available. Use POST /api/account/deletion-request to request account deletion.',
    },
    { status: 410 },
  )
}
