const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);

const HEADERS = { 'Access-Control-Allow-Origin': '*' };

const badRequest = (message) => ({
    statusCode: 400,
    headers: HEADERS,
    body: JSON.stringify({ error: message }),
});

const isAbsent = (v) => v === undefined || v === null;
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 任意の位置情報（latitude / longitude / accuracy）を検証する。
 * 戻り値: { error } または { location }（保存する属性のみ。位置情報なしなら空オブジェクト）
 */
function parseLocation({ latitude, longitude, accuracy }) {
    const hasLat = !isAbsent(latitude);
    const hasLng = !isAbsent(longitude);

    if (!hasLat && !hasLng) {
        // 屋内などで測位できなかった端末もブロックしない。座標なしの accuracy は意味を持たないため 400 で統一
        if (!isAbsent(accuracy)) return { error: 'accuracy requires latitude and longitude' };
        return { location: {} };
    }
    if (hasLat !== hasLng) return { error: 'latitude and longitude must be specified together' };
    if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90) {
        return { error: 'latitude must be a number between -90 and 90' };
    }
    if (!isFiniteNumber(longitude) || longitude < -180 || longitude > 180) {
        return { error: 'longitude must be a number between -180 and 180' };
    }

    const location = { latitude, longitude };
    if (!isAbsent(accuracy)) {
        if (!isFiniteNumber(accuracy) || accuracy < 0) {
            return { error: 'accuracy must be a non-negative number' };
        }
        location.accuracy = accuracy;
    }
    return { location };
}

exports.handler = async (event) => {
    let body;
    try {
        body = JSON.parse(event.body ?? '{}');
    } catch {
        return badRequest('request body must be valid JSON');
    }
    if (typeof body !== 'object' || body === null) return badRequest('request body must be a JSON object');

    const { deviceId, timestamp, category } = body;
    if (!deviceId || !timestamp || !category) {
        return badRequest('deviceId, timestamp, category are required');
    }

    const { error, location } = parseLocation(body);
    if (error) return badRequest(error);

    await docClient.send(new PutCommand({
        TableName: process.env.TABLE_NAME,
        Item: { deviceId, timestamp, category, ...location },
    }));

    return {
        statusCode: 200,
        headers: HEADERS,
        body: JSON.stringify({ ok: true }),
    };
};

// ユニットテスト用
exports.parseLocation = parseLocation;
