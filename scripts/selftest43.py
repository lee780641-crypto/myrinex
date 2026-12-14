"""Run export and queue checks in a temporary library, never approve a user take."""
import os, sys, tempfile, threading
from pathlib import Path
from http.server import ThreadingHTTPServer
import check

root=check.ROOT
sys.path.insert(0,str(root/'studio43'))
import assets,backend,server,graph

with tempfile.TemporaryDirectory() as work:
    import subprocess
    import shutil
    backend.BIN=Path(shutil.which("ffmpeg")).parent
    fixture=Path(work)
    subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-f','lavfi','-i','testsrc2=size=864x480:rate=24',
                    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:v','libx264','-c:a','aac',str(fixture/'av-test.mp4')],check=True)
    subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-i',str(fixture/'av-test.mp4'),'-frames:v','1',str(fixture/'ref-0.png')],check=True)
    assets.ROOT=Path(work)/'projects'
    assets.ROOT.mkdir()
    backend.ROOT=Path(work)
    backend.INPUT=Path(work)/'input'
    import library
    library.ROOT=backend.ROOT
    backend.initialize()
    with ThreadingHTTPServer(('127.0.0.1',0),server.Handler) as test:
        server.PORT=test.server_port
        server.ORIGIN=check.URL=f'http://127.0.0.1:{server.PORT}'
        threading.Thread(target=test.serve_forever,daemon=True).start()
        try:
            import json
            snapshot=check.state()
            dimensions=snapshot['dimensions']
            labels=snapshot['dimension_labels']
            assert set(labels)==set().union(*dimensions.values())
            assert labels['2048x2048']['label']=='□ 2048×2048（1:1）'
            assert labels['2304x1728']['label']=='▭ 2304×1728（4:3）'
            assert labels['1728x2304']['label']=='▯ 1728×2304（3:4）'
            assert labels['864x480']['ratio']=='9:5'
            for key,meta in labels.items():
                w,h=map(int,key.split('x'))
                a,b=map(int,meta['ratio'].split(':'))
                from math import gcd
                assert gcd(a,b)==1 and w*b==h*a
                assert (meta['orientation'],meta['icon'])==({0:('square','□'),1:('landscape','▭'),-1:('portrait','▯')}[(w>h)-(w<h)])
                assert meta['label']==f"{meta['icon']} {w}×{h}（{a}:{b}）"
            print('PASS all resolution labels, exact ratios and orientation icons')
            assert dimensions==backend.DIMENSIONS
            from unittest.mock import patch
            from concurrent.futures import ThreadPoolExecutor
            path=assets.ROOT/'ui_state.json'
            endpoint='/api/ui-state'
            blank={k:[] for k in ('hidden_projects','detached_projects','saved_projects','six_stars','saved_prompts')}
            assert snapshot['ui_state']==blank and not path.exists()
            sample=dict(id='test-1',text='晨光\n远山',media='image')
            saved=dict(blank,hidden_projects=['长镜头'],saved_prompts=[sample])
            assert check.call(endpoint,dict(hidden_projects=['长镜头'],saved_prompts=[sample]))==saved
            patches=[dict(detached_projects=['旧项目']),dict(saved_projects=['新项目']),dict(six_stars=['A'*32])]
            with ThreadPoolExecutor(3) as pool:
                replies=list(pool.map(lambda d:check.call(endpoint,d),patches))
            assert all(r.keys()==blank.keys() for r in replies)
            saved.update(detached_projects=['旧项目'],saved_projects=['新项目'],six_stars=['a'*32])
            assert check.state()['ui_state']==json.loads(path.read_text('utf8'))==saved
            original=path.read_bytes()
            for invalid in (b'[]',b'null',{'unknown':[]},{'hidden_projects':'bad'},
                {'saved_projects':['../x']},{'saved_projects':['CON']},{'detached_projects':[7]},
                {'hidden_projects':['x'*41]},{'six_stars':['g'*32]},{'six_stars':[None]},
                {'hidden_projects':[],'six_stars':['a'*31]},{'saved_projects':['P']*201},
                {'saved_prompts':[sample]*61},{'saved_prompts':None},
                *({'saved_prompts':[s]} for s in [1,{},dict(sample,id=''),dict(sample,id=5),
                    dict(sample,id='a'*129),dict(sample,media='audio'),dict(sample,text='a'*4001),
                    dict(sample,text=False),dict(sample,name='extra'),dict(sample,text='\ud800')])):
                check.reject(endpoint,invalid)
            check.reject(endpoint,{},403,Origin='http://example.invalid')
            check.reject(endpoint,{},403,**{'X-Studio':'0'})
            with patch.object(Path,'replace',side_effect=OSError('simulated write failure')):
                check.reject(endpoint,{'saved_projects':[]})
            assert path.read_bytes()==original and not list(path.parent.glob('*.tmp'))
            assert check.state()['ui_state']==saved
            large=dict(saved_prompts=[dict(id=str(i),text='🌅'*4000,media='video') for i in range(60)],
                       hidden_projects=['项目'+str(i) for i in range(200)])
            assert check.call(endpoint,large)==saved|large
            assert check.state()['ui_state']==saved|large
            assert check.call(endpoint,blank)==blank
            print('PASS shared UI defaults, concurrent patches, atomic failure, auth, limits and invalid data')
            with patch.object(backend,'model_state',return_value=([],dict(image=True,zimage=True,turbo8=True,int8=True))),patch.object(backend,'ref_file',return_value=fixture/'ref-0.png'):
                for kind,mode,preset,node in [('image','edit','image','5'),('image','t2i','image','5'),
                                               ('zimage','t2i','zimage','13'),('video','t2v','turbo8','131')]:
                    sizes=backend.SIZES[kind]
                    assert any(w*3==h*4 for w,h in sizes) and len(set(sizes))==len(sizes)
                    for w,h in sizes:
                        assert (h,w) in sizes and f'{w}x{h}' in dimensions[kind]
                        d=dict(mode=mode,preset=preset,seed=22,width=w,height=h,frames=124,
                               refs=['h3_'+'0'*32+'.png'] if mode=='edit' else [],prompt='晨光')
                        backend.validate('generate',d)
                        inputs=backend.recipe(d).build(d)[node]['inputs']
                        assert (inputs['width'],inputs['height'])==(w,h)
                    for w,h in [(111,433),(4096,4096)]:
                        try:backend.validate('generate',dict(d,width=w,height=h))
                        except ValueError:pass
                        else:raise AssertionError('unexpected resolution')
            print('PASS aspect ratios, transpose, exact graph size, edit and size limits')
            preview=dict(seed=123,mode='t2v',preset='pi4',prompt='晨雾与远山\n小船划过湖面',
                         project='隔离测试',scene='第一场',shot='T01',width=864,height=480,frames=124)
            fixtures=[('generate','queued',dict(preview,refs=['private.png'],prefix='private')),
                      ('generate','running',preview),('import','queued',{'project':'导入'}),
                      ('master','running',{'size':'x2'}),('generate','failed',{'prompt':42})]
            with backend.db() as c:
                c.executemany('INSERT INTO jobs (id,kind,status,request) VALUES(?,?,?,?)',
                    [(f'{i:032x}',kind,status,json.dumps(req)) for i,(kind,status,req) in enumerate(fixtures)])
            jobs={j['id']:j for j in check.state()['jobs']}
            for i,(kind,status,req) in enumerate(fixtures):
                j=jobs[f'{i:032x}']
                assert j['kind']==kind and j['status']==status and not {'request','refs','prefix'}.intersection(j)
                assert {k:j[k] for k in preview}=={k:req.get(k) for k in preview} | (
                    {} if isinstance(req.get('prompt'),str) else {'prompt':None})
            with backend.db() as c:
                assert json.loads(c.execute('SELECT request FROM jobs WHERE id=?',('0'*32,)).fetchone()[0])==fixtures[0][2]
                c.executemany('DELETE FROM jobs WHERE id=?',[(f'{i:032x}',) for i in range(len(fixtures))])
            print('PASS /api/state queue preview, allowlist, multiline prompt, missing and invalid prompt')
            t=assets.import_take(fixture/'av-test.mp4',{'project':'隔离测试'})
            key=t['id']
            check.reject('/api/take-input',{'id':key})
            check.reject('/api/take-input',{'id':'../bad'})
            check.reject('/api/take-input',{'id':key},403,Origin='https://example.org')
            src=fixture/'ref-0.png'
            still=assets.import_take(src,dict(project='隔离测试',kind='image',width=864,height=480))
            from unittest.mock import patch
            move='/api/move'
            body=dict(ids=[still['id'],key],project='新项目 1')
            check.reject(move,body,403,Origin='https://bad.example')
            for ids in ([],[key,key],[key,'0'*32],key,[key,None],[key,'..']):
                check.reject(move,dict(body,ids=ids))
            for project in ('','CON','../a',' a',5):
                check.reject(move,dict(body,project=project))
            before=[assets.get_take(k) for k in body['ids']]
            write=assets._json
            def fail(path,value):
                if path.parent.name==key and value['project']==body['project']: raise PermissionError('simulated')
                write(path,value)
            with patch.object(assets,'_json',side_effect=fail):
                check.reject(move,body)
            assert before==[assets.get_take(k) for k in body['ids']]
            with backend.db() as c:
                import json
                c.execute("INSERT INTO jobs (id,kind,status,request) VALUES(?,?,?,?)",
                          ('1'*32,'generate','queued',json.dumps({'refs':['h3_'+still['id']+'.png']})))
            check.reject(move,body)
            backend.change('1'*32,status='cancelled')
            with backend.db() as c:
                c.execute("UPDATE jobs SET status='running',take_id=? WHERE id=?",(key,'1'*32))
            check.reject(move,body)
            with backend.db() as c:
                c.execute("DELETE FROM jobs WHERE id=?",('1'*32,))
            dst=assets.ROOT/body['project']/'scenes'/t['scene']/'shots'/t['shot']/'takes'/key
            dst.mkdir(exist_ok=True,parents=True)
            check.reject(move,body)
            assert before==[assets.get_take(k) for k in body['ids']]
            dst.rmdir()
            old=check.call('/api/plan-delete',dict(id=still['id']))
            assert check.call(move,body)==dict(moved=body['ids'],project=body['project'])
            assert not check.call(move,body)['moved']
            assert [dict(t,project=body['project']) for t in before]==[assets.get_take(k) for k in body['ids']]
            check.reject('/api/purge',dict(token=old['token']))
            print('PASS batch move, validation, rollback, invalidated deletion plan and idempotence')
            req={'id':still['id']};a=check.call('/api/take-input',req);f=backend.ref_file(a['name'])
            assert f.read_bytes()==src.read_bytes() and check.call('/api/take-input',req)==a
            assert check.call('/inputs/'+a['name'])==src.read_bytes() and len(list(backend.INPUT.iterdir()))==1
            f.write_bytes(b'conflict');check.reject('/api/take-input',req)
            assert f.read_bytes()==b'conflict'
            assert assets.media_path(still['id'],'image').read_bytes()==src.read_bytes()
            plan=check.call('/api/plan-delete',req)
            assert check.call('/api/purge',{'token':plan['token']})['ok']
            print('PASS: take to input, same bytes, dedup, path, origin, conflict and original checks')
            assets.update_take(key,{'locked':True})
            jid=check.call('/api/master',{'id':key,'size':'x2'})['ids'][0]
            move_locked=dict(ids=[key],project='第三项目')
            check.reject(move,move_locked)
            backend.change(jid,status='running')
            check.reject(move,move_locked)
            backend.change(jid,status='queued')
            assert check.call('/api/cancel',{'id':jid})['ok']
            assert backend.jobs()[0]['status']=='cancelled'
            new=check.call('/api/retry',{'id':jid})['ids'][0]
            threading.Thread(target=backend.worker,daemon=True).start()
            mid=check.job_done(new)['master_id']
            original=assets.get_take(key)
            check.call('/api/hide',dict(id=key,mid=mid))
            assert check.call(move,move_locked)['moved']==[key]
            assert check.call('/api/hidden')['items'][0]['label'].startswith(move_locked['project'])
            check.call('/api/restore',dict(id=key,mid=mid))
            assert assets.get_take(key)==dict(original,project=move_locked['project'])
            assert assets.media_path(key,'video',mid).is_relative_to(assets.ROOT/move_locked['project'])
            print('PASS busy guard, hidden master, locked take and master relocation')
            url=f'/export/{key}/{mid}'
            check.reject(url,None,403)
            for status in ['rejected','passed']:
                check.call('/api/review',dict(id=key,mid=mid,status=status))
                if status=='rejected': check.reject(url,None,403)
            f=assets.media_path(key,'video',mid)
            assert check.call(url)==f.read_bytes()
            with f.open('ab') as altered: altered.write(b'integrity-test')
            check.reject(url,None,400)
            assert assets.media_path(key,'video').read_bytes()==(fixture/'av-test.mp4').read_bytes()
            print('OK: temporary queue cancel/retry, review/export, modified output rejection, source preserved')
            args={'id':key}
            assert check.call('/api/hide',args)['ok'] and not check.state()['takes']
            assert check.call('/api/hidden')['items'][0]['id']==key
            assert check.call('/api/restore',args)['ok'] and check.state()['takes'][0]['id']==key
            from unittest.mock import patch
            with patch('library.subprocess.Popen') as launch:
                assert check.call('/api/reveal',args)['ok']
                assert launch.call_args.args[0][1:]==['/select,',str(assets.media_path(key,'video'))]
            check.reject('/api/purge',{'token':'missing'})
            preview=check.call('/api/plan-delete',{'job_id':new})
            assert preview['locked'] and preview['files']==5 and f.exists()
            assert check.call('/api/purge',{'token':preview['token']})['ok'] and not f.exists()
            check.reject('/api/purge',{'token':preview['token']})
            original=assets.media_path(key,'video')
            assert original.is_relative_to(Path(work)) and original.exists()
            preview=check.call('/api/plan-delete',args)
            assert preview['files']==6 and original.exists()
            assert check.call('/api/purge',{'token':preview['token']})['ok']
            assert not original.exists() and not check.state()['takes']
            print('OK: isolated HTTP hide/restore, Explorer arguments, delete preview, master and original purge, token rejection')
        finally:
            backend.HALT.set()
            test.shutdown()
