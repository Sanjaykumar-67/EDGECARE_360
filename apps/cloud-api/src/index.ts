import "dotenv/config";
import { parseServiceConfig, startApi } from "@edgecare/api-core";

const config = parseServiceConfig("cloud", "edgecare-cloud-api");
await startApi(config);
