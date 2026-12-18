/**
 * The build runner (§9.8): what the CodeBuild project runs, from the API's own image. It reads a batch of customer
 * code from S3, type checks and bundles it with the same code the API uses, and writes the results back. It never
 * runs the code, has no database and no secrets.
 */
import { runBuildUnits } from '@sharablework/core';
import { runBuildFromS3 } from '@sharablework/platform-cloud';

const n = await runBuildFromS3(runBuildUnits);
console.log(`Built ${n} piece${n === 1 ? '' : 's'} of code.`);
