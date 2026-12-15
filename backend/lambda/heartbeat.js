const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const TABLE_NAME = process.env.TABLE_NAME;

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

    const { deviceId, timestamp, isMonitoringEnabled } = body;
    if (typeof deviceId !== 'string' || deviceId === '') {
        return response(400, { error: 'deviceId is required' });
    }
    const lastHeartbeatAt = Number.isFinite(timestamp) ? timestamp : Date.now();

    // 管理画面で登録した userName / deviceModel 等を消さないよう、PutItem ではなく SET で部分更新する（未登録なら新規作成される）
    const names = { '#hb': 'lastHeartbeatAt' };
    const values = { ':hb': lastHeartbeatAt };
    let expression = 'SET #hb = :hb';
    if (typeof isMonitoringEnabled === 'boolean') {
        names['#mon'] = 'isMonitoringEnabled';
        values[':mon'] = isMonitoringEnabled;
        expression += ', #mon = :mon';
    }

    try {
        await docClient.send(new UpdateCommand({
            TableName: TABLE_NAME,
            Key: { deviceId },
            UpdateExpression: expression,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
        }));
        return response(200, { deviceId, lastHeartbeatAt });
    } catch (err) {
        console.error('heartbeat error:', err);
        return response(500, { error: err.message });
    }
};
