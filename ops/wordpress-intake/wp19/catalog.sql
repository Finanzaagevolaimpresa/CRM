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
