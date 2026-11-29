const fs = require('node:fs/promises');
const color = 0xff922f;
const markerName = 'zippy-announcement.json';
const destinations = {
  'patch-notes':{channel:'1576340356784586932',marker:markerName},
  downloads:{channel:'1576340329077153953',marker:'zippy-downloads-announcement.json'}
};
const stableTag = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/;

function buildMessage(release, repository, destination='patch-notes') {
  if(!Object.hasOwn(destinations,destination))throw Error('Invalid Zippy destination.');
  if (!release || release.draft || release.prerelease || !release.published_at || !stableTag.test(release.tag_name)) return null;
  const version = release.tag_name.replace(/^v/, '');
  const asset = release.assets?.find(item => item.name === `Hollow-Crown-${version}-Windows.zip` && item.state === 'uploaded' && item.size > 0);
  if (!asset) throw Error(`Attach Hollow-Crown-${version}-Windows.zip before publishing.`);
  const notes = String(release.body || '').trim();
  if (!notes) throw Error('Add patch notes to the release description before publishing.');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw Error('Invalid GitHub repository.');
  const archive = `https://github.com/${repository}/releases`;
  const releaseUrl = `${archive}/tag/${encodeURIComponent(release.tag_name)}`;
  const download = `${archive}/download/${encodeURIComponent(release.tag_name)}/${encodeURIComponent(asset.name)}`;
  const body = destination==='downloads'
    ? `The complete Windows game is ready.\n\n**[Download Hollow Crown ${version}](${download})**\n\nClose the older game, extract the whole ZIP, open **Hollow Crown ${version}**, and run **Hollow Crown.exe**. Both players need **${version}** for online co-op or duels.\n\n[Read the update and patch notes](${releaseUrl})`
    : notes.length > 3000 ? `${notes.slice(0, 3000)}…\n\n[Read the full patch notes](${releaseUrl})` : notes;
  return {
    username:'Zippy', allowed_mentions:{parse:[]},
    embeds:[{title:destination==='downloads'?`Hollow Crown ${version} — Windows download`:`Hollow Crown ${version} is out`,url:releaseUrl,description:body,color,
      fields:[{name:'Windows download',value:`[One complete ZIP](${download})`},{name:'Release archive',value:`[All Hollow Crown builds](${archive})`}],
      footer:{text:'Zippy · Hollow Crown releases'}}]
  };
}

function webhookUrl(secret) {
  let url;
  try { url = new URL(secret); } catch { throw Error('Set the ZIPPY_DISCORD_WEBHOOK repository secret.'); }
  if (url.origin !== 'https://discord.com' || !/^\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(url.pathname) || url.username || url.password)
    throw Error('Use the Discord webhook URL for the intended Zippy channel.');
  url.search = '?wait=true';
  url.hash = '';
  return url;
}

async function announce({release,repository,token,secret,destination='patch-notes',fetchImpl=fetch}) {
  const message = buildMessage(release,repository,destination);
  if (!message) return 'Ignored draft, prerelease, or non-version tag.';
  const target = webhookUrl(secret);
  const markerName = destinations[destination].marker;
  if (!token) throw Error('GitHub release token is unavailable.');
  if (!Number.isSafeInteger(release.id) || release.id <= 0) throw Error('Release ID is invalid.');
  const releaseAssets = `https://api.github.com/repos/${repository}/releases/${release.id}/assets`;
  const headers = {authorization:`Bearer ${token}`,accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
  const api = async (url,options={}) => fetchImpl(url,{...options,headers:{...headers,...options.headers},redirect:'error',signal:AbortSignal.timeout(15000)});
  const list = await api(`${releaseAssets}?per_page=100`);
  if (!list.ok) throw Error(`Could not check the release announcement state (${list.status}).`);
  const previous = (await list.json()).find(asset => asset.name === markerName);
  if (previous?.label?.startsWith('Zippy posted ')) return 'Already announced. No duplicate was sent.';
  if (previous) throw Error(`This release has an unresolved Zippy marker. Check #${destination} before retrying.`);
  const upload = new URL(`https://uploads.github.com/repos/${repository}/releases/${release.id}/assets`);
  upload.searchParams.set('name',markerName);
  upload.searchParams.set('label','Zippy pending');
  const claim = await api(upload,{method:'POST',headers:{'content-type':'application/json'},body:'{"announcer":"Zippy"}'});
  if (claim.status === 422) throw Error(`The announcement claim already exists. Check the release and #${destination} before retrying.`);
  if (!claim.ok) throw Error(`Could not claim this release (${claim.status}).`);
  const marker = await claim.json();
  if (!Number.isSafeInteger(marker.id) || marker.id <= 0) throw Error('A pending marker exists. Check the release before retrying.');
  const markerApi = `https://api.github.com/repos/${repository}/releases/assets/${marker.id}`;
  let posted;
  try {
    posted = await fetchImpl(target,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(message),redirect:'error',signal:AbortSignal.timeout(15000)});
  } catch {
    // A timeout can happen after Discord accepted the message. Keep the claim to prevent duplicate posts.
    throw Error(`Discord did not confirm the request. Check #${destination} before clearing the pending marker.`);
  }
  if (!posted.ok) {
    if (posted.status >= 400 && posted.status < 500) await api(markerApi,{method:'DELETE'});
    throw Error(`Discord rejected the announcement (${posted.status}).`);
  }
  const record = await posted.json();
  if (!/^\d+$/.test(record.id)) throw Error(`Discord returned no message ID. Check #${destination} before retrying.`);
  const completed = await api(markerApi,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({name:markerName,label:`Zippy posted ${record.id}`})});
  if (!completed.ok) throw Error('Zippy posted successfully, but GitHub could not record it. Keep the pending marker to avoid reposting.');
  return `Announced Hollow Crown ${release.tag_name}.`;
}

async function verifyDestinations({secret,downloadsSecret,fetchImpl=fetch}){
  if(!secret||!downloadsSecret)throw Error('Set both ZIPPY_DISCORD_WEBHOOK and ZIPPY_DOWNLOADS_WEBHOOK repository secrets.');
  const hooks={'patch-notes':webhookUrl(secret),downloads:webhookUrl(downloadsSecret)};
  if(hooks['patch-notes'].href===hooks.downloads.href)throw Error('Use different Zippy webhooks for downloads and patch notes.');
  const summary={};
  await Promise.all(Object.entries(hooks).map(async([name,url])=>{
    url.search='';
    const response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw Error(`Could not verify Zippy in #${name}.`);
    const hook=await response.json();
    if(hook.name!=='Zippy'||hook.channel_id!==destinations[name].channel||hook.guild_id!=='1576340272533610576')throw Error(`Invalid Zippy webhook destination for #${name}.`);
    summary[name]={channel:hook.channel_id,name:hook.name,hasAvatar:!!hook.avatar};
  }));
  return summary;
}

async function announceAll({release,repository,token,secret,downloadsSecret,fetchImpl=fetch}){
  // Validate the release and both channels before posting anything.
  if(!buildMessage(release,repository))return 'Ignored draft, prerelease, or non-version tag.';
  await verifyDestinations({secret,downloadsSecret,fetchImpl});
  const results=await Promise.allSettled([
    announce({release,repository,token,secret,destination:'patch-notes',fetchImpl}),
    announce({release,repository,token,secret:downloadsSecret,destination:'downloads',fetchImpl})
  ]);
  const errors=results.filter(result=>result.status==='rejected');
  if(errors.length)throw Error('Could not complete both Zippy announcements. Confirmed posts are recorded separately. Check the workflow and channel markers before retrying.');
  return results.map((result,index)=>`#${index?'downloads':'patch-notes'}: ${result.value}`).join('\n');
}

if (require.main === module) (async () => {
  try {
    const env = process.env;
    const options={secret:env.ZIPPY_DISCORD_WEBHOOK,downloadsSecret:env.ZIPPY_DOWNLOADS_WEBHOOK};
    if(process.argv.includes('--verify')){
      const channels=await verifyDestinations(options);
      console.log('Zippy is connected to #downloads and #patch-notes. Nothing was posted.');
      console.log('Profile pictures configured: '+Object.values(channels).every(channel=>channel.hasAvatar));
    }else{
      const event = JSON.parse(await fs.readFile(env.GITHUB_EVENT_PATH,'utf8'));
      console.log(await announceAll({...options,release:event.release,repository:env.GITHUB_REPOSITORY,token:env.GITHUB_TOKEN}));
    }
  } catch (error) {
    // Fetch and URL errors can contain credentials. Only print our fixed operational errors.
    const safe = /^(Attach Hollow-Crown-|Add patch notes|Invalid |Set both ZIPPY_|Set the ZIPPY_|Use different Zippy|Use the Discord webhook|GitHub release token|Release ID|Could not |This release has |The announcement claim |A pending marker |Discord did not confirm|Discord rejected |Discord returned |Zippy posted successfully)/;
    console.error(safe.test(error.message) ? error.message : 'Zippy could not verify or announce this release. Check the release and workflow configuration.');
    process.exitCode = 1;
  }
})();

module.exports = {buildMessage,announce,announceAll,verifyDestinations};
