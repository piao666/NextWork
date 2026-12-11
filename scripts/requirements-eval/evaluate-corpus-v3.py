"""语料级评估 v3（内部试运行口径，按用户 2026-12-11 决定）。
v2 基础（文档作用域+数值交集）上新增：
 1) 来源定位独立核对：不读系统 sourceVerified——重新从原始文件抽文本，
    核对命中项引文逐字存在于该文件；PDF 核对页码锚点页文本含引文；
    DOCX 核对 blocks.json 中 blockId 存在且块文本含引文、坐标字段与块类型一致。
 2) 召回分组：关键强制（ann.mandatory=true）/ 一般（false）/ uncertain 分别统计；
    关键强制漏提逐项列出。
 3) 强制性一致仅对 ann.mandatory in (true,false) 计分；uncertain 数量与占比单独报告
    （标注侧与系统侧各报一份，防"全标 uncertain 抬高一致率"）。
用法: python3 evaluate-corpus-v3.py <ann1.json> <ann2.json|-> <corpus-report.json>
"""
import json, os, re, sys, zipfile
import pymupdf
from lxml import etree

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
CN = {'零':0,'〇':0,'一':1,'壹':1,'二':2,'贰':2,'两':2,'三':3,'叁':3,'四':4,'肆':4,'五':5,'伍':5,'六':6,'陆':6,'七':7,'柒':7,'八':8,'捌':8,'九':9,'玖':9}
CU = {'十':10,'拾':10,'百':100,'佰':100,'千':1000,'仟':1000}
CB = {'万':1e4,'萬':1e4,'亿':1e8,'億':1e8}
def cn2v(s):
    total=section=cur=0; saw=False
    for ch in s:
        if ch in CN: cur=CN[ch]; saw=True
        elif ch in CU: section+=(cur or 1)*CU[ch]; cur=0; saw=True
        elif ch in CB: section=(section+cur)*CB[ch]; total+=section; section=cur=0; saw=True
        elif ch in '整正': continue
        else: return None
    return total+section+cur if saw else None
def numbers(text):
    out=set()
    for m in re.finditer(r'(\d+(?:\.\d+)?)\s*(万|亿)?', text):
        v=float(m.group(1)); out.add(v*(1e4 if m.group(2)=='万' else 1e8 if m.group(2)=='亿' else 1))
    for m in re.finditer(r'[零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬亿億]+', text):
        v=cn2v(m.group(0))
        if v: out.add(float(v))
    return out
def norm(s): return re.sub(r'\s+','',s or '')
def lcs(a,b):
    best=0; prev=[0]*(len(b)+1)
    for i in range(1,len(a)+1):
        diag=0
        for j in range(1,len(b)+1):
            tmp=prev[j]; prev[j]=diag+1 if a[i-1]==b[j-1] else 0
            best=max(best,prev[j]); diag=tmp
    return best

CORPUS=__import__('os').environ.get('P1_CORPUS_DIR','/tmp/p1-corpus/')
_doc_cache={}
def doc_texts(path):
    """独立重抽：返回 (全文, 页文本列表或None)。"""
    if path in _doc_cache: return _doc_cache[path]
    full, pages = '', None
    try:
        if path.endswith('.pdf'):
            d=pymupdf.open(path); pages=[pg.get_text() for pg in d]; full='\n'.join(pages)
        elif path.endswith('.docx'):
            z=zipfile.ZipFile(path); parts=[]
            for name in z.namelist():
                if re.match(r'word/(document|header\d*|footer\d*)\.xml$', name):
                    root=etree.fromstring(z.read(name))
                    parts.append(''.join(t.text or '' for t in root.iter(W+'t')))
            full='\n'.join(parts)
    except Exception:
        full, pages = '', None
    _doc_cache[path]=(full,pages)
    return full,pages

ann_files=[a for a in sys.argv[1:3] if a!='-']
report=json.load(open(sys.argv[3]))
items=[]
for af in ann_files:
    items += json.load(open(af))['items']
base=CORPUS+'.office-requirements/'
def task_dir(tid):
    cp=base+tid+'/current.json'
    if os.path.isfile(cp):
        v=json.load(open(cp))['storageVersion']; return f'{base}{tid}/v{v}/'
    return base+tid+'/'
ledger=[]
for k,s in report.items():
    for tid in s.get('taskIds',[]):
        d=task_dir(tid)
        if not os.path.isfile(d+'requirements.json'): continue
        t=json.load(open(d+'task.json'))
        docs=[x['fileName'] for x in t['documents']]
        docmap=t['documents']
        blocks=json.load(open(d+'blocks.json')) if os.path.isfile(d+'blocks.json') else []
        for r in json.load(open(d+'requirements.json')):
            ledger.append({'task':tid,'session':k,'docs':docs,'docmap':docmap,'blocks':blocks,**r})

def matches(it,r):
    if it['doc'] not in r['docs']: return False
    srcdoc = next((d for d in r.get('docmap',[]) if d['id']==r['source']['documentId']), None)
    if srcdoc and srcdoc['fileName'] != it['doc']: return False
    na,nl=norm(it['quote']),norm(r['source']['quote'])
    if not na or not nl: return False
    an,ln=numbers(it['quote']),numbers(r['source']['quote'])
    if an and ln and not (an & ln): return False
    if an and not ln: return False
    return na in nl or nl in na or lcs(na,nl)>=8

def independent_source_check(it,r):
    """返回 (ok, reasons)。独立核对文件/锚点/原文，不读 sourceVerified。"""
    reasons=[]
    annfull,_=doc_texts(CORPUS+it['doc'])
    if not annfull: return False,['标注文件不可独立读取']
    if norm(it['quote']) not in norm(annfull): reasons.append('标注引文不在原文')
    srcdoc=next((d for d in r.get('docmap',[]) if d['id']==r['source']['documentId']),None)
    ledgerfile=CORPUS+(srcdoc['fileName'] if srcdoc else it['doc'])
    full,pages=doc_texts(ledgerfile)
    if not full: return False,['台账来源文件不可独立读取']
    if norm(r['source']['quote']) not in norm(full): reasons.append('台账引文不在其来源原文')
    blk=next((b for b in r['blocks'] if b['blockId']==r['source']['blockId'] and b['sourceId']==r['source']['documentId']),None)
    if blk is None: reasons.append('blockId 不存在')
    else:
        if norm(r['source']['quote']) not in norm(blk['text']): reasons.append('引文不在锚点块文本')
        a=blk['anchor']
        if a['kind']=='pdf':
            pg=a.get('page')
            if pages is None or pg is None or pg<1 or pg>len(pages): reasons.append('PDF页锚点无效')
            elif norm(r['source']['quote']) not in norm(pages[pg-1]): reasons.append('引文不在锚点页')
        if a['kind']=='docx' and blk['type']=='cell':
            if not all(k in a for k in ('tableIndex','rowIndex','cellIndex')): reasons.append('单元格坐标缺失')
    return (not reasons), reasons

groups={'key':{'total':0,'hit':0},'general':{'total':0,'hit':0},'uncertain':{'total':0,'hit':0}}
key_misses=[]; hit_src_ok=0; hit_total=0; mand_total=mand_ok=0; disagreements=[]
src_failures=[]; unmatched_ann=[]
for it in items:
    g='key' if it.get('mandatory') is True else 'general' if it.get('mandatory') is False else 'uncertain'
    groups[g]['total']+=1
    cands=[r for r in ledger if matches(it,r)]
    if not cands:
        unmatched_ann.append({'doc':it['doc'],'quote':it['quote'][:50],'group':g})
        if g=='key': key_misses.append({'doc':it['doc'],'quote':it['quote'],'obligation':it.get('obligation','')})
        continue
    groups[g]['hit']+=1; hit_total+=1
    best=cands[0]
    ok,reasons=independent_source_check(it,best)
    if ok: hit_src_ok+=1
    else: src_failures.append({'doc':it['doc'],'req':best['id'],'reasons':reasons})
    if it.get('mandatory') in (True,False):
        mand_total+=1
        if (best.get('strength')=='mandatory')==it['mandatory']: mand_ok+=1
        else: disagreements.append({'doc':it['doc'],'quote':it['quote'][:40],'ann':it['mandatory'],'sys':best.get('strength')})

sys_uncertain=[r for r in ledger if r.get('strength')=='unknown' or r.get('extractionStatus')=='needs_review']
unmatched_ledger=[{'task':r['task'],'id':r['id'],'quote':r['source']['quote'][:50]} for r in ledger if not any(matches(it,r) for it in items)]
def pct(a,b): return f'{a}/{b} = {a/b:.1%}' if b else 'n/a'
print(json.dumps({
 'annotatedItems':len(items),
 'recallOverall':pct(hit_total,len(items)),
 'recallKeyMandatory':pct(groups['key']['hit'],groups['key']['total']),
 'recallGeneral':pct(groups['general']['hit'],groups['general']['total']),
 'recallUncertainGroup':pct(groups['uncertain']['hit'],groups['uncertain']['total']),
 'keyMandatoryMisses':key_misses,
 'independentSourceAccuracy':pct(hit_src_ok,hit_total),
 'sourceCheckFailures':src_failures,
 'mandatoryAgreement':pct(mand_ok,mand_total),
 'mandatoryDisagreements':disagreements,
 'annotationUncertain':{'count':groups['uncertain']['total'],'ratio':pct(groups['uncertain']['total'],len(items))},
 'systemUncertainOrNeedsReview':{'count':len(sys_uncertain),'ratio':pct(len(sys_uncertain),len(ledger)),'ledgerTotal':len(ledger)},
 'unmatchedAnnotations':unmatched_ann,
 'unmatchedLedgerItems':unmatched_ledger,
},ensure_ascii=False,indent=1))
