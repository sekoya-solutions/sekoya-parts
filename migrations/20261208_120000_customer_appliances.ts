// Saved appliances (issue #215, docs/adr/0014-customer-accounts.md): each
// row an existing appliance model a customer saved, with an optional name.
//
// A table of the project's own, like appliance_models and compatibility
// (docs/adr/0006-content-management.md), rather than a Payload array field:
// a Payload number field is stored as numeric, which cannot hold a foreign
// key to appliance_models' integer ids. Outside Payload's schema, so
// visitors never reach it through Payload's API, and generated migrations
// never touch it. Written by hand, with no schema snapshot.
//
// Its rows go with their account through customer_id's ON DELETE CASCADE,
// so "Delete my account", the daily purge (cms/accounts/purge.ts) and an
// editor's deletion in the admin take them. They go with their model through
// model_id's: a catalog reload (scripts/generate.ts), whose TRUNCATE ...
// CASCADE empties appliance_models, empties this table too, since the
// models' ids then name other appliances.
//
// The cap of MAX_APPLIANCES per account is held by cms/accounts/
// saved-appliances.ts, which locks the account's row before counting; the
// unique key saves a model once per account; the label's limit is
// APPLIANCE_LABEL_MAX characters, checked again here.
import {
  type MigrateDownArgs,
  type MigrateUpArgs,
  sql,
} from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "customer_appliances" (
     "id" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     "customer_id" integer NOT NULL REFERENCES "customers" ("id") ON DELETE CASCADE,
     "model_id" integer NOT NULL REFERENCES "appliance_models" ("id") ON DELETE CASCADE,
     "label" varchar(40) NOT NULL DEFAULT '',
     "created_at" timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT "customer_appliances_model_key" UNIQUE ("customer_id", "model_id")
   );`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "customer_appliances";`);
}
