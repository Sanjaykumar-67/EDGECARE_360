import "dotenv/config";
import { parseServiceConfig, startApi } from "@edgecare/api-core";

const config = parseServiceConfig("edge", "edgecare-hospital-edge");
await startApi(config);
