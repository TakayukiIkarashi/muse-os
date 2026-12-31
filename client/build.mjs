// クライアントの束ね方は SDK が決める（どの Space でも同じ本番ビルドになる）。
import { buildClient } from "@hatch/space-sdk/build";

await buildClient();
