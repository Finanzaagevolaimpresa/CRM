"""The versioned SQL is a transaction fragment. No database or process access in this module."""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
NAME = '20261228180000_wp19_finite_recovery'
REFERENCE = HERE / '20261227110000_wp19_isolated_candidate.sql'
SQL = HERE / NAME / 'migration.sql'
REF_SHA = '471f21cf6f4c1b4921b8462bab33755e96543adc4c07e32cb51a018d9283f522'
SQL_SHA = 'd9cdb7ee15bd6203fcf6eaaef4e0e268f5c9798df21477f4f4c2c2a3246bc2a8'
PREFIX = '40681b682a262d8b8248cab49646899cb8a048b7dd0c07935d86037e26f00d89'
HEX = re.compile('[a-f0-9]{64}')

# Fingerprint structural definitions, including ACLs and triggers. Version/role differences
# can never be solved by ignoring objects. Derive the new fingerprint on a matching clone.
CATALOG = """
WITH parts AS (
  SELECT jsonb_build_array('rel',c.relname,c.relkind,c.relrowsecurity,c.relforcerowsecurity,
    pg_get_userbyid(c.relowner),c.relacl::text)::text s
    FROM pg_class c WHERE relnamespace='public'::regnamespace
  UNION ALL SELECT jsonb_build_array('col',table_name,column_name,ordinal_position,udt_name,
    column_default,is_nullable,collation_name)::text FROM information_schema.columns WHERE table_schema='public'
  UNION ALL SELECT jsonb_build_array('con',conrelid::regclass::text,conname,pg_get_constraintdef(oid),
    convalidated,condeferrable,condeferred)::text FROM pg_constraint WHERE connamespace='public'::regnamespace
  UNION ALL SELECT jsonb_build_array('idx',tablename,indexname,indexdef)::text FROM pg_indexes WHERE schemaname='public'
  UNION ALL SELECT jsonb_build_array('trg',tgrelid::regclass::text,tgname,pg_get_triggerdef(oid),tgenabled)::text
    FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
  UNION ALL SELECT jsonb_build_array('fn',proname,pg_get_functiondef(oid),proacl::text,pg_get_userbyid(proowner))::text
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind IN ('f','p')
  UNION ALL SELECT jsonb_build_array('enum',enumtypid::regtype::text,enumsortorder,enumlabel)::text FROM pg_enum
    WHERE enumtypid IN (SELECT oid FROM pg_type WHERE typnamespace='public'::regnamespace)
)
SELECT encode(sha256(convert_to(string_agg(s,chr(10) ORDER BY s COLLATE "C"),'UTF8')),'hex') FROM parts
""".strip()
LEDGER = """SELECT encode(sha256(convert_to('{' || string_agg(to_json(migration_name)::text || ':' ||
    to_json(checksum)::text, ',' ORDER BY migration_name COLLATE "C") || '}', 'UTF8')), 'hex')
    FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"""
INSTANCE = """SELECT encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex'),
  (SELECT oid FROM pg_database WHERE datname=current_database()),
  (SELECT encode(sha256(convert_to("producerCode",'UTF8')),'hex') FROM "SecureLeadGatewayKeyVersion"
     WHERE status='ACTIVE' AND "acceptFrom"<=clock_timestamp() AND "acceptUntil" IS NULL
       AND "retiredAt" IS NULL AND "revokedAt" IS NULL) FROM pg_control_system()"""


def sha(value):
    return hashlib.sha256(value).hexdigest()


def require(ok, code):
    if not ok:
        raise ValueError(code)


def verified_fragment():
    ref, sql = REFERENCE.read_bytes(), SQL.read_bytes()
    require(sha(ref) == REF_SHA and sha(sql) == SQL_SHA, 'DDL_PIN')
    body = ref.split(b'CREATE TABLE ', 1)[1].split(b');\n\nCREATE FUNCTION ', 1)
    guard, actual = sql.split(b'CREATE TABLE ', 1)
    table, rest = actual.split(b')$definition$, issuer);', 1)
    require(table.replace(b'= %L', b"= 'SYNTHETIC_WORDPRESS'") == body[0] and table.count(b'%L') == 1
            and rest == b'\nEND $table$;\n\nCREATE FUNCTION ' + body[1].removesuffix(b'COMMIT;\n')
            and PREFIX.encode() in guard and b'WP19_EMPTY_FIXTURE_REQUIRED' not in guard, 'DDL_DELTA')
    return sql


@dataclass(frozen=True)
class Pins:
    cluster: str
    database_oid: str
    issuer: str
    attempt: str
    before: str
    after: str


def transaction(pins: Pins):
    """Produce sealed bytes only. The caller must consume the independent release proof first."""
    require(type(pins) is Pins and all(isinstance(s, str) and HEX.fullmatch(s) for s in
            (pins.cluster, pins.issuer, pins.attempt, pins.before, pins.after))
            and isinstance(pins.database_oid, str) and re.fullmatch('[1-9][0-9]{0,9}', pins.database_oid)
            and pins.before != pins.after, 'MISSING_PINS')
    header = f"""BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL wp19.attempt = '{pins.attempt}';
SET LOCAL wp19.stage = 'BEFORE_RELEASE';
SET LOCAL wp19.cluster = '{pins.cluster}';
SET LOCAL wp19.database_oid = '{pins.database_oid}';
SET LOCAL wp19.issuer = '{pins.issuer}';
SET LOCAL wp19.migration = '{NAME}';
DO $before$ BEGIN
  IF ({CATALOG}) IS DISTINCT FROM '{pins.before}' THEN RAISE EXCEPTION 'WP19_CATALOG_BEFORE'; END IF;
END $before$;
"""
    tail = f"""DO $after$ BEGIN
  IF ({CATALOG}) IS DISTINCT FROM '{pins.after}' OR EXISTS (SELECT FROM "Wp19RecoveryAdmission")
    THEN RAISE EXCEPTION 'WP19_CATALOG_AFTER'; END IF;
  INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
    VALUES (gen_random_uuid()::text, '{SQL_SHA}', clock_timestamp(), '{NAME}', transaction_timestamp(), 1);
  IF (SELECT count(*) FROM "_prisma_migrations") <> 80 OR NOT EXISTS (
      SELECT FROM "_prisma_migrations" WHERE migration_name='{NAME}' AND checksum='{SQL_SHA}'
        AND finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1)
    THEN RAISE EXCEPTION 'WP19_LEDGER'; END IF;
END $after$;
COMMIT;
"""
    return header.encode() + verified_fragment() + tail.encode()
