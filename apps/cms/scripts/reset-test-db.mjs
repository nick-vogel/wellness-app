// Drops and recreates wellness_test before each integration run so tests
// always start from a clean schema. Connects as the compose file's own
// superuser (POSTGRES_USER/POSTGRES_PASSWORD in ../../docker-compose.yml),
// via the maintenance `postgres` database, never the app DATABASE_URL.
import pg from 'pg'

const client = new pg.Client({
  connectionString: 'postgresql://wellness:wellness@localhost:5433/postgres',
})

await client.connect()
await client.query('DROP DATABASE IF EXISTS wellness_test WITH (FORCE)')
await client.query('CREATE DATABASE wellness_test')
await client.end()
console.log('wellness_test dropped and recreated')
