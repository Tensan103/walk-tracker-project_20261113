const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const HEARTBEATS_TABLE_NAME = process.env.HEARTBEATS_TABLE_NAME;
const DEVICES_TABLE_NAME = process.env.DEVICES_TABLE_NAME;

const TTL_SECONDS = 40 * 24 * 60 * 60;

const HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
};

const response = (statusCode, body) => ({
    statusCode,
    headers: HEADERS,
    body: JSON.stringify(body),
});

exports.handler = async (event) => {
    let body;
    try {
        body = JSON.parse(event.body || '{}');
    } catch {
        return response(400, { error: 'Invalid JSON body' });
    }

    const { deviceId } = body;
    if (typeof deviceId !== 'string' || deviceId === '') {
        return response(400, { error: 'deviceId is required' });
    }
    const timestamp = Number.isFinite(body.timestamp) ? body.timestamp : Date.now();
    const isMonitoringEnabled = typeof body.isMonitoringEnabled === 'boolean' ? body.isMonitoringEnabled : true;

    try {
        await Promise.all([
            // 失敗率算出・グラフ用の時系列履歴（40日で TTL 削除）
            docClient.send(new PutCommand({
                TableName: HEARTBEATS_TABLE_NAME,
                Item: {
                    deviceId,
                    timestamp,
                    isMonitoringEnabled,
                    ttl: Math.floor(timestamp / 1000) + TTL_SECONDS,
                },
            })),
            // 直近の死活状態。管理画面で登録した userName 等を消さないよう SET で部分更新する（未登録なら作成）
            docClient.send(new UpdateCommand({
                TableName: DEVICES_TABLE_NAME,
                Key: { deviceId },
                UpdateExpression: 'SET lastHeartbeatAt = :ts, isMonitoringEnabled = :mon',
                ExpressionAttributeValues: { ':ts': timestamp, ':mon': isMonitoringEnabled },
            })),
        ]);
        return response(200, { deviceId, timestamp, isMonitoringEnabled });
    } catch (err) {
        console.error('writeHeartbeat error:', err);
        return response(500, { error: err.message });
    }
};
