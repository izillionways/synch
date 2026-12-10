import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const stateFile = '.github/dockerhub-published.json';

function plan(release, tagSha, image, previous, force = false, source) {
  assert(!release.draft && !release.prerelease, 'Only stable published releases are supported');
  assert(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(release.tag_name)
    && release.tag_name !== 'latest', 'Release tag must be a valid versioned Docker tag');
  assert(typeof tagSha === 'string' && /^[a-f0-9]{40}$/.test(tagSha), 'Invalid release tag commit SHA');
  const sha = source === undefined ? tagSha : source?.commit;
  assert(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha), 'Invalid release source commit SHA');
  assert(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(image),
    'Set DOCKERHUB_USERNAME or DOCKERHUB_IMAGE (namespace/repository)');
  const current = { tag: release.tag_name, sha, image };
  return { ...current, tag_sha: tagSha,
    changed: force || Object.keys(current).some(key => current[key] !== previous[key]) };
}

if (process.argv.includes('--test')) {
  const release = { tag_name: '0.4.6', draft: false, prerelease: false };
  const sha = 'a'.repeat(40);
  const previous = plan(release, sha, 'example/synch', {});
  assert.equal(previous.changed, true);
  const tagSha = 'c'.repeat(40);
  const source = { commit: 'd'.repeat(40), apiBaseUrl: 'https://api.synch.run' };
  const snapshot = plan(release, tagSha, 'example/synch', {}, false, source);
  assert.equal(snapshot.sha, 'd'.repeat(40), 'Build the original full source, not the plugin snapshot');
  assert.equal(snapshot.tag_sha, 'c'.repeat(40), 'Mirror the upstream tag without retargeting it');
  assert.equal(previous.tag_sha, sha, 'Legacy release tags still identify the build source');
  assert.equal(plan(release, tagSha, 'example/synch', snapshot, false, source).changed, false);
  assert.equal(plan(release, tagSha, 'example/synch', snapshot, false,
    { ...source, commit: 'e'.repeat(40) }).changed, true);
  for (const invalid of [null, {}, { commit: 'main' }, { commit: '../main' }, { commit: ['d'.repeat(40)] }]) {
    assert.throws(() => plan(release, tagSha, 'example/synch', {}, false, invalid),
      'Invalid snapshot metadata must not fall back to the plugin snapshot');
  }
  assert.throws(() => plan(release, 'main', 'example/synch', {}, false, source));
  assert.equal(plan(release, sha, 'example/synch', previous).changed, false);
  assert.equal(plan({ ...release, tag_name: '0.4.7' }, sha, 'example/synch', previous).changed, true);
  assert.equal(plan(release, 'b'.repeat(40), 'example/synch', previous).changed, true);
  assert.equal(plan(release, sha, 'other/synch', previous).changed, true);
  assert.equal(plan(release, sha, 'example/synch', previous, true).changed, true);
  for (const tag_name of ['bad\ntag', '../main', 'latest', 'v'.repeat(129)]) {
    assert.throws(() => plan({ ...release, tag_name }, sha, 'example/synch', {}));
  }
  assert.throws(() => plan({ ...release, prerelease: true }, sha, 'example/synch', {}));
  assert.throws(() => plan({ ...release, draft: true }, sha, 'example/synch', {}));
  assert.throws(() => plan(release, 'main', 'example/synch', {}));
  assert.throws(() => plan(release, sha, 'Example/synch\ninjected=true', {}));
  console.log('Release detection checks passed');
} else {
  const api = endpoint => JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8' }));
  const release = api('repos/hjinco/synch/releases/latest');
  const { sha: tagSha } = api(`repos/hjinco/synch/commits/${encodeURIComponent(release.tag_name)}`);
  // Since 0.6.0, release tags contain only the plugin; metadata pins the full source.
  const { tree } = api(`repos/hjinco/synch/git/trees/${tagSha}`);
  const sourceFile = tree.find(entry => entry.path === 'release-source.json');
  assert(!sourceFile || sourceFile.type === 'blob', 'Release source metadata must be a file');
  const sourceBlob = sourceFile ? api(`repos/hjinco/synch/git/blobs/${sourceFile.sha}`) : undefined;
  assert(!sourceBlob || sourceBlob.encoding === 'base64', 'Unsupported release source metadata encoding');
  const source = sourceBlob ? JSON.parse(Buffer.from(sourceBlob.content, 'base64').toString('utf8')) : undefined;
  const publish = process.env.PUBLISH !== 'false';
  const image = process.env.DOCKERHUB_IMAGE || (process.env.DOCKERHUB_USERNAME
    ? `${process.env.DOCKERHUB_USERNAME}/synch` : (publish ? '' : 'local/synch'));
  const previous = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const result = plan(release, tagSha, image, previous, process.env.FORCE === 'true' || !publish, source);
  appendFileSync(process.env.GITHUB_OUTPUT,
    Object.entries({ ...result, publish }).map(([key, value]) => `${key}=${value}\n`).join(''));
  console.log(JSON.stringify(result));
}
