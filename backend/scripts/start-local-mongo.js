// Spins up a disposable, local-only MongoDB instance for development/testing
// so the pipeline can run end-to-end without installing MongoDB as a system
// service. Data lives in a temp directory and is discarded when this process
// exits - not for production use.
const { MongoMemoryServer } = require('mongodb-memory-server');

async function main() {
  const mongod = await MongoMemoryServer.create({
    instance: {
      port: 27017,
      dbName: 'bias-analysis'
    }
  });

  console.log(`MONGO_READY ${mongod.getUri('bias-analysis')}`);

  const shutdown = async () => {
    await mongod.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(err => {
  console.error('Failed to start local MongoDB:', err);
  process.exit(1);
});
