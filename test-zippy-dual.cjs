const test=require('node:test');
const assert=require('node:assert/strict');
const {buildMessage,announceAll,verifyDestinations}=require('./zippy-release.cjs');
const repository='Rvven11/hollow-crown-releases';
const release={id:46,tag_name:'v4.6',published_at:'2026-11-29T00:00:00Z',body:'Orange Zippy. Press Z to summon.',assets:[{name:'Hollow-Crown-4.6-Windows.zip',state:'uploaded',size:164699695}]};
const secret='https://discord.com/api/webhooks/111/fake-patch-token';
const downloadsSecret='https://discord.com/api/webhooks/222/fake-download-token';
function fixture({wrongDestination=false,ambiguousDownload=false}={}){
  const assets=new Map(),calls=[],posts=[];let nextId=900;
  const fetchImpl=async(input,options={})=>{
    const url=new URL(input),method=options.method||'GET';calls.push({url:url.href,method,headers:options.headers});
    if(url.hostname==='discord.com'){
      assert.equal(options.headers?.authorization,undefined,'GitHub token must never be sent to Discord');
      const channel=url.pathname.includes('/222/')?'downloads':'patch-notes';
      if(method==='GET')return Response.json({name:'Zippy',guild_id:'1576340272533610576',channel_id:wrongDestination?'wrong':channel==='downloads'?'1576340329077153953':'1576340356784586932',avatar:'orange-avatar'});
      posts.push({channel,message:JSON.parse(options.body)});
      if(channel==='downloads'&&ambiguousDownload)throw Error('socket failure could contain the webhook URL');
      return Response.json({id:String(++nextId)});
    }
    assert.equal(options.headers.authorization,'Bearer fake-github-token');
    if(method==='GET')return Response.json([...assets.values()]);
    if(url.hostname==='uploads.github.com'){
      const name=url.searchParams.get('name');if(assets.has(name))return Response.json({}, {status:422});
      const asset={id:++nextId,name,label:url.searchParams.get('label')};assets.set(name,asset);return Response.json(asset);
    }
    const asset=[...assets.values()].find(a=>a.id===Number(url.pathname.split('/').at(-1)));
    if(method==='PATCH'){Object.assign(asset,JSON.parse(options.body));return Response.json(asset);}
    if(method==='DELETE'){assets.delete(asset.name);return Response.json({});}
    throw Error('Unexpected test request');
  };
  return {assets,calls,posts,options:{release,repository,token:'fake-github-token',secret,downloadsSecret,fetchImpl}};
}
test('download announcement uses the same ZIP and gives clear install steps',()=>{
  const full=buildMessage(release,repository),download=buildMessage(release,repository,'downloads');
  assert.equal(full.embeds[0].description,release.body);
  assert.match(download.embeds[0].title,/Windows download/);
  assert.match(download.embeds[0].description,/extract the whole ZIP/);
  assert.equal(full.embeds[0].fields[0].value,download.embeds[0].fields[0].value);
  assert.deepEqual(download.allowed_mentions,{parse:[]});
});
test('two channel announcements have independent duplicate protection',async()=>{
  const f=fixture();await announceAll(f.options);
  assert.equal(f.posts.length,2);assert.deepEqual(new Set(f.posts.map(p=>p.channel)),new Set(['downloads','patch-notes']));
  assert.match(f.assets.get('zippy-announcement.json').label,/^Zippy posted /);
  assert.match(f.assets.get('zippy-downloads-announcement.json').label,/^Zippy posted /);
  await announceAll(f.options);assert.equal(f.posts.length,2,'reruns do not repost either channel');
});
test('configuration check reads both destinations and avatars without posting',async()=>{
  const f=fixture(),result=await verifyDestinations(f.options);
  assert.equal(result.downloads.hasAvatar,true);assert.equal(result['patch-notes'].hasAvatar,true);
  assert.equal(f.posts.length,0);assert.ok(f.calls.every(c=>c.method==='GET'));
});
test('missing, duplicate or wrong-channel webhooks cannot send announcements',async()=>{
  const f=fixture();await assert.rejects(announceAll({...f.options,downloadsSecret:''}),/Set both/);assert.equal(f.calls.length,0);
  await assert.rejects(announceAll({...f.options,downloadsSecret:secret}),/different Zippy/);assert.equal(f.calls.length,0);
  const wrong=fixture({wrongDestination:true});await assert.rejects(announceAll(wrong.options),/Invalid Zippy webhook destination/);assert.equal(wrong.posts.length,0);
});
test('an ambiguous delivery cannot duplicate the successful other channel',async()=>{
  const f=fixture({ambiguousDownload:true});
  await assert.rejects(announceAll(f.options),/Could not complete both/);
  assert.match(f.assets.get('zippy-announcement.json').label,/^Zippy posted /);
  assert.equal(f.assets.get('zippy-downloads-announcement.json').label,'Zippy pending');
  await assert.rejects(announceAll(f.options),/Could not complete both/);
  assert.equal(f.posts.length,2,'no repeated webhook POST after an uncertain delivery');
});
test('drafts and prereleases never contact either channel',async()=>{
  const f=fixture();assert.match(await announceAll({...f.options,release:{...release,draft:true}}),/Ignored/);
  assert.match(await announceAll({...f.options,release:{...release,prerelease:true}}),/Ignored/);
  assert.equal(f.calls.length,0);
});
