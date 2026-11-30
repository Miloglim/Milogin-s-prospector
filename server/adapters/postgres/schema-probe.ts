/** Read-only startup probe: log enough schema state to diagnose migration failures. */
import type { Pool } from "pg";


const KEY_TABLES = [
  "crm_customers", "identity_outbox", "crm_schema_migrations", "crm_customer_contacts",
  "crm_lead_idempotency", "crm_customer_status_events", "crm_customer_status_state",
  "crm_assignment_groups", "crm_mail_accounts", "crm_sample_mail_packages",
];

export async function probeSchema(pool: Pool, log: { write(level: string, context: string, message: string): void }): Promise<void> {
  try {
    const who = await pool.query("SELECT current_user AS usr, current_database() AS db, current_schema() AS schema");
    log.write("INFO", "schema.probe", `connection ${JSON.stringify(who.rows[0])}`);

    const owners = await pool.query(
      `SELECT tablename, tableowner FROM pg_tables WHERE schemaname = current_schema() AND tablename = ANY($1) ORDER BY tablename`,
      [KEY_TABLES],
    );
    log.write("INFO", "schema.probe", `owners ${owners.rows.map(r => `${r.tablename}=${r.tableowner}`).join(", ")}`);

    const privs = await pool.query(
      `SELECT has_table_privilege('crm_customers','SELECT') AS sel,
              has_table_privilege('crm_customers','INSERT') AS ins,
              has_table_privilege('crm_customers','UPDATE') AS upd,
              has_table_privilege('crm_customers','DELETE') AS del,
              has_schema_privilege(current_schema(),'CREATE') AS create_schema`,
    );
    log.write("INFO", "schema.probe", `crm_customers privileges ${JSON.stringify(privs.rows[0])}`);

    const columns = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'crm_customers' ORDER BY ordinal_position`,
    );
    log.write("INFO", "schema.probe", `crm_customers columns ${columns.rows.map(r => r.column_name).join(",")}`);

    const versions = await pool.query("SELECT version FROM crm_schema_migrations ORDER BY version");
    log.write("INFO", "schema.probe", `applied migrations ${versions.rows.map(r => r.version).join(",")}`);
  } catch (error) {
    log.write("WARN", "schema.probe", `probe failed ${error instanceof Error ? error.message : String(error)}`);
  }
}