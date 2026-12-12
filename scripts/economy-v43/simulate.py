#!/usr/bin/env python3
"""朋友局配对试验。仅用 Python 3.9+ 标准库。"""
import argparse
import csv
import json
import math
import statistics as stats
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path
from random import Random

import scenarios

OLD, V42, V43 = 'main', 'v4.2', 'v4.3'
VERSIONS = (OLD, V42, V43)
PROFILES = 'HNC'
STYLES = 'SBA'
FLEETS = ('SSBBBAAMMM', 'SSBBAA', 'SSBA')
HOURS = [(450,1410),(420,1380),(450,1410),(420,1380),(480,1440),
         (450,1410),(420,1380),(450,1410),(360,1380),(480,1440)] + [
         (450,1380),(510,1410)]*3 + [(480,1350),(570,1410),(510,1380),(510,1380)]
GROUP = [0]*10+[1]*6+[2]*4
CARS = {i:(s,p) for i,_,s,p in scenarios.CARS_CATALOG}
BASELINE = {
    'k_inc': dict(S=.86,B=1.,A=1.18), 'k_risk': dict(S=.62,B=.95,A=1.38),
    'a_full_prime':360, 'a_full_normal':420, 'a_radar_prime':180, 'a_radar_normal':300,
}
ORIGINAL = {
    'k_inc': dict(S=.82,B=.94,A=1.26), 'k_risk': dict(S=.50,B=.90,A=1.08),
    'a_full_prime':420, 'a_full_normal':450, 'a_radar_prime':300, 'a_radar_normal':360,
}
CONFIG = {OLD:BASELINE, V42:ORIGINAL, V43:ORIGINAL}
# 统一资金路线，实际支付扩容与买车开销，4 辆后仅在有闲车时卖出最低价车。
STOCK = dict(S=['m03','m08','m09'],B=['m19','m04','m21'],
             A=['m20','m05','m07'],M=['m17','m04','m09'])
PATH = ('m02',3,'m17',4,'m04','m07','m13','m26','m15')
ITEMS = {'insure':(25,2),'shield':(75,1),'bounty':(10,1),'cone':(15,2)}

def configure(candidate):
    # 每个子进程只运行一套系数。主进程先按原系数验算示例，再校验候选。
    CONFIG[V43]={**ORIGINAL, 'k_inc':ORIGINAL['k_inc'].copy(), 'k_risk':ORIGINAL['k_risk'].copy()}
    if candidate:
        CONFIG[V43]['k_inc'].update(B=.86,A=1.29)
        CONFIG[V43]['k_risk']['B']=.72
    for fn in (spec,limits,income,raw,base_report,protection):
        fn.cache_clear()

def rnd(x):
    return math.floor(x+0.5)

def rounded_ratio(num,den):
    return (2*num+den)//(2*den)

def hundred(n):
    return 100*rnd(n/100)

def base(p):
    return 16000*(p/32800)**.4

@lru_cache(None)
def spec(v, model):
    style,price = model
    cfg=CONFIG[v]
    rounding=rnd if v==V43 else round
    inc=rounding(base(price)*cfg['k_inc'][style]/100)*100
    ratio=.54+.24*(1-math.exp(-.18*math.log2(price/32800)))
    fine=rounding(inc*ratio*cfg['k_risk'][style]/10)*10
    return inc,fine,20 if style=='B' else 10

@lru_cache(None)
def limits(v,style,prime):
    return scenarios.report_thresholds(style,prime,CONFIG[v])

@lru_cache(None)
def income(v,model,bps,t):
    i,_,_=spec(v,model)
    minutes=max(0,min(t,480))
    if v==V43:
        linear=45 if model[0]=='A' else 88
        numerator=minutes*(linear*480+(100-linear)*minutes)
        return (i*numerator//(100*480*480))*bps//10000
    p=minutes/480
    linear,c=({'S':(.70,.30),'B':(.85,.15),'A':(.55,.45)}[model[0]] if v==OLD
              else ((.45,.55) if model[0]=='A' else (.88,.12)))
    return math.floor(math.floor(i*(linear*p+c*p*p))*(bps/10000))

@lru_cache(None)
def raw(v,model,t):
    _,f,s=spec(v,model)
    if t<=s: return 0
    if t>480:
        overtime=min(t,720)-480
        bonus=.35*(overtime/240) if v==V43 else .35*overtime/240
        return rnd(f*(1+bonus))
    p=(t-s)/(480-s)
    return rnd(f*(.18*p+.82*p**2.4))

def light(v,tod):
    if v==OLD: return 60
    if v==V43 and tod>=1380: return 1440-tod
    return min(60,max(0,tod-450))

def insured_fine(fine,full,insured):
    if not insured: return fine
    return rnd(min(fine,full)*.4)+max(0,fine-full)

def capped(v,fine,inc,t,host,a):
    if v==OLD: return fine
    progress=min(240,max(0,t-480))
    start=75 if host else 60
    delta=25 if host and v==V43 else 40
    f=min(fine,inc*(start*240+delta*progress)//24000)
    return f if host else (f*(180+a)+120)//240

@lru_cache(None)
def base_report(v,model,bps,prime,t,a,ins,paid):
    start,full,_=limits(v,model[0],prime)
    f=raw(v,model,t)
    if not paid and t<full:
        span=full-start
        step=max(0,t-start)
        if v==V43:
            f=rounded_ratio(f*(45*(span-step)+100*step),100*span)
        else:
            q=step/span
            f=rnd(f*((.5+.5*q) if v==OLD else (.45+.55*q)))
    f=insured_fine(f,spec(v,model)[1],ins)
    return capped(v,f,income(v,model,bps,t),t,False,a)

@lru_cache(None)
def protection(model,bps,prime,a,ins):
    # 固定本次报价的光照、车位及保险状态。逐分钟生成被抓净额的历史最大值。
    first=max(limits(V43,model[0],prime)[0],360 if ins else 0)
    peak=0
    result=[0]*481
    for t in range(first,481):
        inc=income(V43,model,bps,t)
        f=base_report(V43,model,bps,prime,t,a,ins,False)
        peak=max(peak,inc-f)
        result[t]=peak-inc+f
    return result

def report_fine(v,model,bps,prime,t,a,ins,paid,protect=True):
    t=min(t,720)
    f=base_report(v,model,bps,prime,t,a,ins,paid)
    if v==V43 and not paid and protect:
        d=protection(model,bps,prime,a,ins)[min(t,480)]
        f-=d if t<=480 else rounded_ratio(d*(720-t),240)
    return max(0,f)

def rates(v,style,t,start,full,a,used):
    if t<full:
        f=max(0,(t-start)/(full-start))
        p=.55+.45*f if v==OLD else (.40+.40*f**1.4)*(.8 if style=='A' else 1)
        p=min(p,1-(60-a)*45/6000 if v==V43 else .55+.45*a/60)
        return p,1-p,0.
    escape=0.
    if style=='A' and not used and v!=OLD:
        escape=a/240 if v==V43 else .25*int(a==60)
    if v==V43:
        fail=(60-a)*45/6000
        return 1-escape-fail,fail,escape
    fail=.45*(1-a/60)
    return 1-fail-escape,fail,escape

def report_outcome(v,roll,chance,fail,escape):
    if v==V43:
        roll=math.floor(roll*10000)/10000
        if roll>=1-escape:return 'drift'
        return 'failure' if fail>0 and roll>=chance else 'success'
    if roll<escape:return 'drift'
    return 'failure' if roll>=escape+chance else 'success'

def split(v,amount,reward,mult):
    if v==V43: basis=max(0,(amount*70//100-reward)*100//70)
    else: basis=max(0,math.floor((math.floor(amount*.70)-reward)/.70))
    return basis,rnd(basis*mult)

def v43_rewards(amount,elapsed,start,full,paid_price=None):
    big=elapsed>=full
    if big:
        span=480-full
        step=min(span,elapsed-full)
        reward_units=35*(span-step)+45*step
        credit_units=120*(span-step)+165*step
    else:
        span=full-start
        step=max(0,elapsed-start)
        reward_units=12*(span-step)+30*step
        credit_units=0
    denominator=100*span
    reward=amount*reward_units//denominator if paid_price is None else fee(V43,amount,paid_price,big)
    basis=max(0,amount*7//10-reward)*10//7
    return reward,basis,rounded_ratio(basis*credit_units,denominator)

def fee(v,amount,cost,big):
    if v==V43 and not big: return min(amount*35//100,cost*120//100)
    return min(amount//2,cost*3)

def pool(v,carry,new,credit):
    total=sum(credit)
    if total==0: return [0]*len(credit),0,(carry+new if v==V43 else 0)
    released=min(carry,new) if v==V43 else 0
    budget=max(3000,new+released)
    paid=[budget*c//total for c in credit]
    left=carry-released+budget-sum(paid) if v==V43 else 0
    return paid,budget-new-released,left

def bookable(friend,hours,left,used):
    return friend and hours in (4,6,8) and used<2 and (left is None or left>hours*60)

def due(now,valet,expiry):
    if expiry is not None and now>=expiry and (valet is None or expiry<=valet):
        return 'expiry',expiry
    if valet is not None and now>=valet: return 'valet',valet
    return None,None

def schedule(seed,days):
    # 每个玩家每日一条独立的随机序列，版本间共享时刻、同刻先后、意愿和巡查对象。
    out=[]
    for day in range(days):
        events=[]
        hot=Random(seed*30017+day)
        if day%10==0:
            hosts=list(range(20))
            hot.shuffle(hosts)
            if day and set(hosts[:2]) & set(prev):
                while set(hosts[:2]) & set(prev): hot.shuffle(hosts)
        j=2*(day%10)
        prev=hosts[j:j+2]
        for i,(w,b) in enumerate(HOURS):
            group=GROUP[i]
            r=Random(100000*seed+100*day+(i-16 if group==2 else i+4))
            times=range(w,b,5)
            if group==2:
                count=r.choice([4,5,5,6])
                def pick(xs):
                    return max(xs,key=lambda x:r.random()**(.8 if 540<=x<1020 or 1320<=x<1380 else 1))
                slots={pick(range(w,720,5)),pick(range(720,1080,5)),pick(range(1080,b,5))}
                while len(slots)<count: slots.add(pick([t for t in times if t not in slots]))
            else: slots=r.sample(times,(22,6)[group])
            for k,t in enumerate(sorted(slots)):
                yard=r.random() < (.30,.50,.65)[group] or k==0
                patrol=r.random() < (.22,.35,.45)[group] or k==0
                events.append((t,r.random(),i,k==0,yard,patrol,r.sample(range(20),2),
                               r.random(),r.random(),r.random(),r.random(),r.random()))
        out.append((sorted(events),set(prev)))
    return out

class Player:
    def __init__(self,i,seed,growth,rotate):
        self.id=i
        self.g=GROUP[i]
        choices=(('SSBBBAAMMM','SSBBAM','SBAM') if rotate else FLEETS)[self.g]
        self.kind=choices[(i-(0,10,16)[self.g]+seed-1)%len(choices)]
        self.cash=0 if growth else 100000
        self.limit=2 if growth else 3
        self.garage=['m01'] if growth else []
        self.owned=set(self.garage)
        self.goals={}
        self.stage=0
        self.cd=0
        self.exits=defaultdict(int)
        self.shields=defaultdict(int)
        self.spooks=defaultdict(lambda:-1440)
        self.bag=[]
        self.bought=Counter()
        self.cars=[]
        self.days=[]
        self.parking=[]
        self.night=self.caught=0
        self.ledger=Counter()
        self.visits=0

    def add(self,kind,amount):
        self.cash+=amount
        self.ledger[kind]+=amount

    def buy(self,item,cost):
        if self.cash<cost or self.bought[item]>=ITEMS[item][1]: return False
        self.bought[item]+=1
        self.add('items',-cost)
        return True

    def upgrade(self,t):
        if self.stage>=len(PATH): return
        key=PATH[self.stage]
        if type(key)==int:
            price={3:120000,4:450000}[key]
            if self.cash<price:return
            self.limit=key
        else:
            price=CARS[key][1]
            if self.cash<price:return
            self.garage.append(key)
            self.owned.add(key)
            reward={3:5000,6:15000}.get(len(self.owned),0)
            if reward:self.add('collection',reward)
        self.add('asset',-price)
        self.goals[str(key)]=t/1440
        self.stage+=1

    def economy(self,v):
        if not self.garage: return hundred(base(250000)) if v!=OLD else self.fixed_e
        vals=[base(CARS[k][1]) if v==V43 else spec(v,CARS[k])[0] for k in self.garage]
        return max(16000,hundred(stats.mean(sorted(vals,reverse=True)[:self.limit])))

    def reserve(self,desired):
        if not self.garage: return desired,(desired,250000)
        free=[k for k in self.garage if all(c.key!=k for c in self.cars)]
        if not free:return None,None
        key=max(free,key=lambda k:CARS[k][1]*(1.15 if CARS[k][0]==desired else 1))
        return key,CARS[key]

class Stay:
    def __init__(self,p,key,model,s,t,hot,bonus,v):
        self.p,self.key,self.model,self.s,self.t=p,key,model,s,t
        self.host=s//3
        self.prime=s%3==0
        self.bps=rnd((1.15 if self.prime else 1)*(1.25 if hot else 1)*(100+bonus)*100)
        self.style=model[0]
        self.start,self.full,self.radar=limits(v,self.style,self.prime)
        self.valet=None
        self.hidden=self.count=self.shield=0
        self.used=self.ins=False
        self.cover=0

def price(e,k):
    return max(500,hundred(e*ITEMS[k][0]/100))

class World:
    def __init__(self,seed,v,mode):
        self.v=v
        self.growth=mode=='growth'
        self.items=mode!='bare'
        self.protect=mode!='no_protection'
        self.valets=mode!='no_valet' and v!=OLD
        self.pool_rule=V42 if mode=='old_pool' else v
        self.photo_rule=V42 if mode=='old_photo' else v
        self.light_rule=V42 if mode=='old_light' else v
        self.players=[Player(i,seed,self.growth,mode=='rotate') for i in range(20)]
        for p in self.players:
            if mode=='stock':
                p.garage=STOCK[p.kind].copy()
                p.owned=set(p.garage)
                p.cash=810000-sum(CARS[k][1] for k in p.garage)
            p.fixed_e=spec(v,(p.kind if p.kind!='M' else 'B',250000))[0]
        self.lots=[None]*60
        self.cones={}
        self.conecd=defaultdict(int)
        self.stats=Counter()
        self.pool=0
        self.previous_hot=set()
        self.est_basis=0
        self.est_new=0
        self.pick=Random(seed*10007)

    def leave(self,c,t,kind):
        assert self.lots[c.s] is c and (kind=='valet' or c.valet is None or c.valet>t)
        p=c.p
        got=income(self.v,c.model,c.bps,t-c.t)
        p.add('income',got)
        if kind=='valet':p.add('valet',-(got*12//100))
        p.exits[c.host]=max(p.exits[c.host],t+5)
        p.cars.remove(c)
        self.lots[c.s]=None
        if c.t%1440>=1290 and c.t>=4*1440:
            p.night+=1
            p.caught+=int(kind in ('tickets','reports'))
        self.daystats[kind]+=1
        self.daystats['earningMinutes']+=min(480,t-c.t)

    def handle_due(self,t):
        for p in self.players:
            for c in p.cars[:]:
                why,at=due(t,c.valet,None)
                if why:self.leave(c,at,why)

    def park(self,p,t,night,hot):
        while len(p.cars)<p.limit:
            desired=p.kind
            if desired=='M':
                desired=('A' if sum(c.style=='A' for c in p.cars)<2 else 'S') if night else 'B'
            key,model=p.reserve(desired)
            if not key:break
            best=-1
            score=0
            for s,occ in enumerate(self.lots):
                if occ is not None:continue
                h=s//3
                if h==p.id or p.exits[h]>t or self.cones.get(s,0)>t:continue
                x=(1.15 if s%3==0 else 1)*(1.25 if h in hot else 1)
                if model[0]=='A':x+=GROUP[h]*.1
                x+=self.pick.random()*.05
                if x>score:score,best=x,s
            if best<0:
                self.daystats['noSlot']+=1
                break
            bonus=2 if len(p.owned)>=6 else int(len(p.owned)>=3)
            c=Stay(p,key,model,best,t,best//3 in hot,bonus,self.v)
            self.lots[best]=c
            p.cars.append(c)
            if night and self.valets and bookable(True,8,None,p.reservations):
                if c.style=='A' or (p.g==2 and c.style=='B'):
                    c.valet=t+480
                    p.reservations+=1
            if self.items and night:
                if p.shields[c.host]<=t and self.pick.random()<.07 and p.buy('shield',price(p.e,'shield')):
                    c.shield=1
                    c.cover=price(p.e,'shield')
                elif self.pick.random()<.18 and p.buy('insure',price(p.e,'insure')):
                    c.ins=True

    def shield(self,c,p,t):
        if c.shield!=1 or t-c.t>=480:return False
        c.shield=2
        c.p.shields[c.host]=t+2880
        p.add('consolation',min(rnd(c.p.e*.12),rnd(c.cover*.25)))
        self.daystats['shields']+=1
        return True

    def ticket(self,p,t,first):
        for s in range(p.id*3,p.id*3+3):
            if self.cones.get(s,0)>t:
                if self.cones[s]-t<=60: del self.cones[s]
                elif first and p.cash>=max(500,hundred(.05*p.e)):
                    p.add('items',-max(500,hundred(.05*p.e)))
                    del self.cones[s]
            c=self.lots[s]
            if c is None:continue
            dt=t-c.t
            if (dt<60 and not first) or dt<=spec(self.v,c.model)[2]:continue
            if c.shield==2 and dt<480 or self.shield(c,p,t): continue
            f=insured_fine(raw(self.v,c.model,dt),spec(self.v,c.model)[1],c.ins and dt<1440)
            amt=capped(self.v,f,income(self.v,c.model,c.bps,dt),dt,True,60)
            self.leave(c,t,'tickets')
            c.p.add('fines',-amt)
            p.add('host',math.floor(amt*(.85 if p.tickets<6 else .15)) if self.v==V43
              else amt*(85 if p.tickets<6 else 15)//100)
            p.tickets+=1

    def quote(self,c,p,t,paid,a):
        v=self.v
        dt=t-c.t
        ins=c.ins and dt<1440
        big=dt>=c.full
        amt=report_fine(v,c.model,c.bps,c.prime,dt,a,ins,paid,self.protect)
        chance,fail,esc=(1.,0.,0.) if paid else rates(self.light_rule,c.style,dt,c.start,c.full,a,c.used)
        penalty=max(10*rnd(p.e/500),rnd(amt*.25)) if fail>0 and v!=OLD else 0
        if penalty>p.cash:return None
        if paid and v==OLD:big=dt>=360  # 基线随手拍报价未传车型/车位
        if big:
            full=360 if paid and v==OLD else c.full
            q=min(1,(dt-full)/(480-full))
            mult=(1.15+.35*q if v==OLD else 1.2+.45*q)
            ir=.35+.1*q
        else:
            mult=1 if v==OLD else 0
            q=max(0,(dt-c.start)/(c.full-c.start))
            ir=(.15+.2*q if v==OLD else .12+.18*q)
        cost=p.bag[0] if paid else 0
        if self.pool_rule==V43 and (not paid or self.photo_rule==V43):
            win,basis,credit=v43_rewards(amt,dt,c.start,c.full,cost if paid else None)
        else:
            win=fee(self.photo_rule,amt,cost,big) if paid else math.floor(amt*ir+1e-9)
            basis,credit=split(self.pool_rule,amt,win,mult)
        # 用昨日奖池和当前本人的权重估算增加一笔记录后的边际分红。
        # 两种状态的预计全服分母都包含当前已知贡献。
        estimate=max(self.est_basis,self.credits,1)
        prior=max(self.est_new,self.direct+self.basis*7//10)
        carry=self.pool if v==V43 else 0
        before=max(3000,prior+min(carry,prior))
        after=prior+basis*7//10
        div=max(3000,after+min(carry,after))*(p.credit+credit)/(estimate+credit)-before*p.credit/estimate
        ev=chance*(win+div)-fail*penalty-cost
        return ev,amt,chance,fail,esc,penalty,win,basis,credit,big,paid

    def patrol(self,p,t,manual,roll,impulse,prefer):
        v=self.v
        a=light(self.light_rule,t%1440)
        best=None
        for s,c in enumerate(self.lots):
            if c is None or c.p is p or s//3==p.id:continue
            dt=t-c.t
            if dt<180 or (dt<c.radar and c.host not in manual):continue
            if c.shield==2 and dt<480:continue
            free=(t>=p.cd and dt>=c.start and t>=c.hidden and not (c.ins and dt<360))
            for paid in (False,True):
                if paid and not p.bag or not paid and not free:continue
                q=self.quote(c,p,t,paid,a)
                if q is None:continue
                if best is None or q[0]>best[0]:
                    best,target=q,c
        if best is None:return
        ev,amt,chance,fail,esc,penalty,win,basis,credit,big,paid=best
        if ev<=150 and impulse>=.03:return
        c=target
        if paid:
            p.bag.pop(0)
            self.daystats['photos']+=1
        elif t<p.cd: raise AssertionError
        self.daystats['big' if big else 'early']+=1
        if v!=OLD and self.shield(c,p,t):return
        outcome=report_outcome(v,roll,chance,fail,esc)
        if outcome=='drift':
            c.used=True
            c.hidden=t+60
            p.cd=t+15
            self.daystats['escapes']+=1
        elif outcome=='failure':
            p.cd=t+(5 if v==OLD else 25)
            self.daystats['fails']+=1
            if penalty:
                p.add('failed',-penalty)
                c.p.add('comp',penalty//2)
                self.direct+=penalty-penalty//2
                if c.count<2 and t-p.spooks[c.p.id]>=1440:
                    p.spooks[c.p.id]=t
                    c.hidden=t+60
                    c.count+=1
        else:
            if v==OLD and self.shield(c,p,t):return
            if not paid:p.cd=t+30
            self.leave(c,t,'reports')
            c.p.add('fines',-amt)
            p.add('bounty',win)
            self.basis+=basis
            self.credits+=credit
            p.credit+=credit
            if v==V43 and not big:assert credit==0

    def visit(self,t,i,first,yard,patrol,manual,roll,impulse,shop,cone,choice,hot):
        p=self.players[i]
        p.visits+=1
        night=t%1440>=1290
        if self.growth: p.upgrade(t)
        for c in p.cars[:]:
            dt=t-c.t
            if dt>=475 or (not night and p.g==0 and c.style=='B' and dt>=c.start-15):
                self.leave(c,t,'manual')
        if self.growth:
            while len(p.garage)>p.limit:
                k=min(p.garage,key=lambda k:CARS[k][1])
                if any(c.key==k for c in p.cars):break
                p.garage.remove(k)
                p.add('asset',CARS[k][1]*6//10)
            p.e=p.economy(self.v)
        if self.items and shop<.09 and len(p.bag)<2:
            cost=price(p.e,'bounty')
            if p.buy('bounty',cost):
                if self.photo_rule!=V43:p.bag[:]=[cost]*len(p.bag)
                p.bag.append(cost)
        if self.items and cone<.005:
            h=manual[0]
            if h!=i and self.conecd[h]<=t:
                for s in range(h*3,h*3+3):
                    if self.lots[s] is None and p.buy('cone',price(p.e,'cone')):
                        self.cones[s]=t+120
                        self.conecd[h]=t+1440
                        break
        self.park(p,t,night,hot)
        if yard:self.ticket(p,t,first)
        if patrol and (t>=p.cd or p.bag):self.patrol(p,t,manual,roll,impulse,choice)

    def day(self,d,events,hot,record):
        self.daystats=Counter()
        self.direct=self.basis=self.credits=0
        opening=self.pool
        for p in self.players:
            p.ledger.clear()
            p.open=p.cash
            p.tickets=p.credit=p.reservations=p.visits=0
            if d%7==0:p.bought.clear()
            else:p.bought['insure']=p.bought['bounty']=0
            p.e=p.economy(self.v)
        last=None
        for tod,_,*event in events:
            t=d*1440+tod
            if last!=t:
                self.handle_due(t)
                last=t
            self.visit(t,*event,hot if tod>=480 else self.previous_hot)
        self.previous_hot=hot
        self.handle_due((d+1)*1440-1)
        new=self.basis*7//10+self.direct
        self.est_new,self.est_basis=new,self.credits
        payments,sub,self.pool=pool(self.pool_rule,opening,new,[p.credit for p in self.players])
        self.daystats['subsidy']=sub
        self.daystats['toPool']=new
        self.daystats['poolLoss']=opening+new+sub-sum(payments)-self.pool
        assert self.daystats['poolLoss']>=0
        if self.pool_rule==V43:assert self.daystats['poolLoss']==0
        for p,payment in zip(self.players,payments):
            p.add('div',payment)
            assert not payment or p.credit>0
            assert p.cash-p.open==sum(p.ledger.values())
            assert len(p.cars)<=p.limit and p.reservations<=2
            if record:
                net=p.cash-p.open-p.ledger['asset']-p.ledger['collection']
                p.days.append(net)
                p.parking.append(sum(p.ledger[k] for k in ('income','fines','valet','comp')))
                self.daystats['visits'+PROFILES[p.g]]+=p.visits
                self.daystats.update(p.ledger)
        if record:
            self.daystats['walletChange']=sum(p.cash-p.open for p in self.players)
            self.daystats['netIssued']=self.daystats['walletChange']+self.pool-opening
            self.stats.update(self.daystats)

    def run(self,calendar):
        for d,(events,hot) in enumerate(calendar):
            self.day(d,events,hot,d>=4)
        n=len(calendar)-4
        groups=defaultdict(list)
        goals=defaultdict(list)
        parking=defaultdict(list)
        nights=Counter()
        caught=Counter()
        for p in self.players:
            g=PROFILES[p.g]
            groups[g+p.kind].extend(p.days)
            groups[g].extend(p.days)
            for key in (g,g+p.kind):
                parking[key].extend(p.parking)
                nights[key]+=p.night
                caught[key]+=p.caught
            if self.growth:
                for k in PATH: goals[g+str(k)].append(p.goals.get(str(k)))
        avg={key:stats.mean(rows) for key,rows in groups.items()}
        if not self.growth:
            for g in PROFILES:avg[g+'eq']=stats.mean(avg[g+x] for x in STYLES)
            avg['adv']=100*(avg['Heq']/avg['Ceq']-1)
            avg['allAdv']=100*(avg['H']/avg['C']-1)
            for k in STYLES:avg['adv'+k]=100*(avg['H'+k]/avg['C'+k]-1)
        amounts={k:v/n for k,v in self.stats.items()}
        amounts['closingPool']=self.pool
        amounts['unpaidParking']=sum(income(self.v,c.model,c.bps,len(calendar)*1440-c.t)
                                    for p in self.players for c in p.cars)
        amounts['garageListValue']=sum(CARS[k][1] for p in self.players for k in p.garage)
        return dict(avg=avg,world=amounts,goals=goals,
                    parking={k:stats.mean(x) for k,x in parking.items()},nights=nights,caught=caught,
                    tails={g:[scenarios.percentile(r,q) for q in (10,90)] for g,r in groups.items()})

def trial(job):
    seed,days,mode=job
    calendar=schedule(seed,days)
    return seed,mode,{v:World(seed,v,mode).run(calendar) for v in VERSIONS}

def isolate(job):
    seed,days=job
    calendar=schedule(seed,days)
    scenarios=('fixed','no_protection','no_valet','old_pool','old_photo','old_light')
    return {mode:World(seed,V43,mode).run(calendar) for mode in scenarios}

def paired(xs):
    mid=stats.mean(xs)
    assert len(xs)==20
    width=2.093024*stats.stdev(xs)/math.sqrt(20)
    return dict(mean=mid,low=mid-width,high=mid+width,
                improved=sum(x>0 for x in xs),same=xs.count(0),worse=sum(x<0 for x in xs))

def summarize(rows,mode):
    result={}
    for v in VERSIONS:
        values=[r[v] for r in rows]
        a={k:stats.mean(x['avg'][k] for x in values) for k in values[0]['avg']}
        result[v]={'avg':a,'world':{k:stats.mean(x['world'].get(k,0) for x in values)
                    for k in sorted(set().union(*(x['world'] for x in values)))}}
        result[v]['parking']={k:stats.mean(x['parking'][k] for x in values) for k in values[0]['parking']}
        result[v]['nightPct']={k:100*sum(x['caught'][k] for x in values)/max(1,sum(x['nights'][k] for x in values))
                               for k in values[0]['nights']}
        if mode=='growth':
            milestones={}
            for k in values[0]['goals']:
                all_times=[t for x in values for t in x['goals'][k]]
                times=[t for t in all_times if t is not None]
                milestones[k]=dict(done=len(times),total=len(all_times),
                                    median_of_buyers=stats.median(times) if times else None)
            result[v]['milestones']=milestones
        else:
            result[v]['spread']={g:100*(max(a[g+k] for k in STYLES)/min(a[g+k] for k in STYLES)-1)
                                 for g in PROFILES}
            result[v]['tailMean']={g:[stats.mean(x['tails'][g][i] for x in values) for i in [0,1]]
                                   for g in values[0]['tails']}
    if mode!='growth':
        result['comparisons']={v:{k:paired([x[v]['avg'][k]-x[V43]['avg'][k] for x in rows])
                                  for k in ('adv','allAdv','advS','advB','advA')} for v in [OLD,V42]}
    return result

def check():
    assert not bookable(False,4,None,0) and not bookable(True,6,360,0)
    assert bookable(True,6,361,1) and not bookable(True,8,None,2)
    assert due(480,480,480)==('expiry',480) and due(600,480,None)==('valet',480)
    assert due(479,480,None)==(None,None)
    assert pool(V43,60000,20000,[0,9])==([0,40000],0,40000)
    assert pool(V43,60000,20000,[0,0])==([0,0],0,80000)
    assert pool(V43,0,1000,[1,1])==([1500,1500],2000,0)
    assert pool(V43,0,3001,[1,1])==([1500,1500],0,1)
    assert fee(V43,11532,3600,False)==4036
    assert income(OLD,('B',250000),10000,240)==16696
    assert income(V43,('B',250000),10000,240)==15933
    assert income(V43,CARS['m01'],11500,435)==15456
    f=report_fine(V43,CARS['m01'],10000,False,440,30,True,False)
    assert v43_rewards(f,440,240,420)[2]==1283
    assert [report_outcome(V43,r,*rates(V43,'A',480,180,420,30,False))
            for r in [.649999,.65,.874999,.875]]==['success','failure','failure','drift']
    assert abs(rates(V43,'A',479,180,420,59,False)[0]-.7466666667)<1e-8
    assert rates(V43,'A',480,180,420,60,False)==(.75,0.,.25)
    for a in range(61):
        for st in STYLES:
            q=rates(V43,st,480,180,420,a,False)
            assert abs(sum(q)-1)<1e-12 and min(q)>=0
    check_curves()
    w=World(1,V43,'fixed')
    c=Stay(w.players[0],'B',('B',250000),4,0,False,0,V43)
    c.valet=240
    c.p.cars.append(c)
    w.lots[4]=c
    w.daystats=Counter()
    w.handle_due(239)
    assert w.lots[4] is c
    w.handle_due(360)
    w.handle_due(361)
    assert w.lots[4] is None and c.p.cash==114022
    print('Boundary checks passed',flush=True)

def check_curves():
    for m in CARS.values():
        for prime in [False,True]:
            bps=11500 if prime else 10000
            first=limits(V43,m[0],prime)[0]
            prev=0
            for t in range(first,721):
                net=income(V43,m,bps,t)-report_fine(V43,m,bps,prime,t,60,False,False)
                assert net>=0 and (t>480 or net>=prev)
                prev=net

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--jobs',type=int,default=4)
    ap.add_argument('--days',type=int,default=60)
    ap.add_argument('--candidate',action='store_true',help='只替换 v4.3 的 B 满产、B 风险和 A 满产系数')
    ap.add_argument('--first-seed',type=int,default=1)
    ap.add_argument('--modes',nargs='+',choices=['fixed','bare','growth','rotate','stock'],default=['fixed','growth','bare'])
    ap.add_argument('--output')
    ap.add_argument('--isolate',action='store_true',help='单独移除一条规则，使用同价车队')
    ap.add_argument('--test-only',action='store_true')
    args=ap.parse_args()
    check()
    if args.days<=4: ap.error('需要超过 4 天')
    configure(args.candidate)
    if args.candidate:check_curves()
    if args.test_only:return
    start=args.first_seed
    out=Path(args.output or ('v43-results'+('/candidate' if args.candidate else '')+
                             ('/seed-'+str(start) if start!=1 else '')))
    out.mkdir(exist_ok=True,parents=True)
    jobs=[(s,args.days,m) for m in args.modes for s in range(start,start+20)]
    by_mode=defaultdict(dict)
    with ProcessPoolExecutor(max_workers=args.jobs,initializer=configure,initargs=(args.candidate,)) as ex:
        if args.isolate:
            rows=list(ex.map(isolate,[(s,args.days) for s in range(start,start+20)]))
            summary={}
            for case in rows[0]:
                summary[case]={}
                for field,key in [('avg','adv'),('world','netIssued'),('world','fines'),('world','reports')]:
                    summary[case][key]=paired([row['fixed'][field][key]-row[case][field][key] for row in rows])
            (out/'isolate.json').write_text(json.dumps(dict(days=args.days,summary=summary,
              seeds=dict(enumerate(rows,start))),ensure_ascii=False,indent=2),encoding='utf-8')
            return
        for seed,mode,r in ex.map(trial,jobs):
            by_mode[mode][seed]=r
            if seed%5==0:print(mode,seed,flush=True)
            if seed==start+19:
                summary=summarize(list(by_mode[mode].values()),mode)
                (out/(mode+'.json')).write_text(json.dumps({'days':args.days,
                   'k_inc':CONFIG[V43]['k_inc'],'k_risk':CONFIG[V43]['k_risk'],'summary':summary,
                   'seeds':by_mode[mode]},ensure_ascii=False,indent=2),encoding='utf-8')
                if mode!='growth':
                    print(summary['comparisons'][OLD]['adv'],summary[V43]['spread'],flush=True)
                    with (out/(mode+'.csv')).open('w',encoding='utf-8-sig',newline='') as f:
                        writer=csv.writer(f)
                        writer.writerow(['seed','main_pct','v42_pct','v43_pct','narrowing_pp'])
                        for i,data in by_mode[mode].items():
                            a,b,c=(data[v]['avg']['adv'] for v in VERSIONS)
                            writer.writerow([i,a,b,c,a-c])

    if 'fixed' in args.modes and start==1:
        sample=trial((777,args.days,'fixed'))[2]
        (out/'seed777.json').write_text(json.dumps(sample,ensure_ascii=False,indent=2),encoding='utf-8')

if __name__=='__main__':
    main()
