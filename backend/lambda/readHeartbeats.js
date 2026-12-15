const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const TABLE_NAME = process.env.TABLE_NAME;

const DEFAULT_DAYS = 31;
const MIN_DAYS = 1;
const MAX_DAYS = 40; // TTL (40日) より古い履歴は存在しないため

const HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
};

const response = (statusCode, body) => ({
    statusCode,
    headers: HEADERS,
    body: JSON.stringify(body),
});

function parseDays(raw) {
    const n = Number(raw);
    if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) return DEFAULT_DAYS;
    return Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(n)));
}

exports.handler = async (event) => {
    const days = parseDays(event.queryStringParameters?.days);
    const since = Date.now() - days * 24 * 60 * 60 * 1000;

    try {
        const heartbeats = [];
        let exclusiveStartKey;
        do {
            const data = await docClient.send(new ScanCommand({
                TableName: TABLE_NAME,
                FilterExpression: '#ts >= :since',
                ProjectionExpression: 'deviceId, #ts, isMonitoringEnabled',
                ExpressionAttributeNames: { '#ts': 'timestamp' },
                ExpressionAttributeValues: { ':since': since },
                ExclusiveStartKey: exclusiveStartKey,
            }));
            heartbeats.push(...(data.Items ?? []));
            exclusiveStartKey = data.LastEvaluatedKey;
        } while (exclusiveStartKey);

        return response(200, { heartbeats });
    } catch (err) {
        console.error('readHeartbeats error:', err);
        return response(500, { error: err.message });
    }
};
