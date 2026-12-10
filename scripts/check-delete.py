"""Non-destructive to existing accounts. All writes are confined to two new test users."""
import json, secrets, sys
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError
base=sys.argv[1].rstrip('/') if len(sys.argv)>1 else 'http://127.0.0.1:8088'
client=build_opener(ProxyHandler({}))
def http(method,path,want,token=None,data=None):
    headers={'Content-Type':'application/json'}
    if token: headers['Authorization']='Bearer '+token
    req=Request(base+path,method=method,headers=headers,data=None if data is None else json.dumps(data).encode())
    try: resp=client.open(req,timeout=10)
    except HTTPError as exc:resp=exc
    with resp:
        body=resp.read()
        if resp.status!=want:raise RuntimeError(f'{method} {path}: expected {want}, got {resp.status}')
        return json.loads(body) if body else None
def check(ok,label):
    if not ok: raise RuntimeError(label)
    print('[OK]',label)
def account():
    return http('POST','/auth/register',201,data={'email':'delete-'+secrets.token_hex(8)+'@example.test','password':secrets.token_urlsafe(24)})['access_token']
a,b=account(),account()
tx='/api/transactions'
def add(desc,amount):
    return http('POST',tx,201,a,dict(description=desc,amount=amount,category='Еда',date='2026-12-05'))['id']
d=add('Ужин',400000); keep=add('Чай',5000)
r='/api/reports/summary?from=2026-12-01&to=2026-12-31'
check(http('GET',r,200,a)['total']==405000 and http('GET',r,200,a)['total']==405000,'Прогретый отчёт до удаления: 4050 ₽')
path=tx+'/'+str(d)
http('DELETE',path,401);http('DELETE',path,404,b)
check(len(http('GET',tx,200,a))==2,'Другой пользователь не может удалить расход')
http('DELETE',path,204,a)
report=http('GET',r,200,a)
check(report['total']==5000 and report['items'][0]['amount']==5000,'Тот же период сразу после удаления: 50 ₽ вместо 4050 ₽')
check([x['id'] for x in http('GET',tx,200,a)]==[keep],'Удалён только ужин, чай остался')
http('DELETE',path,404,a); http('DELETE',tx+'/0',400,a)
