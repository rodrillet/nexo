-- A imagem oficial executa este script apenas ao criar um volume de dados.
DO $$
DECLARE secret text := btrim(pg_read_file('/run/secrets/db_app'), E'\r\n');
BEGIN
  IF secret !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Credencial inválida.'; END IF;
  EXECUTE format('CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', secret);
END $$;
REVOKE ALL ON DATABASE nexo FROM PUBLIC;
GRANT CONNECT ON DATABASE nexo TO nexo_app;
GRANT USAGE, CREATE ON SCHEMA public TO nexo_app;
