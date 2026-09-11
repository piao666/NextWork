export async function rollbackGatewaySessionPreparation(params) {
    try {
        await params.prepared?.rollback?.();
    }
    catch (error) {
        params.onError?.(error);
    }
}
