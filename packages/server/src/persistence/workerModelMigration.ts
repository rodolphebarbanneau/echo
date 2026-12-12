import type { EchoMigration } from "./migrations.ts";

export const workerModelMigration: EchoMigration = {
  version: 7,
  name: "007_space_worker_model",
  sql: `
    ALTER TABLE space_policy ADD COLUMN worker_model_selection_json TEXT;
  `,
};
