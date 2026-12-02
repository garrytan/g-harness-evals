# Power of the solved-ticket comparison for the always-on engineer design (PREREGISTRATION.md, Analysis).
# Each simulated window has a base pass rate drawn from 0.35 to 0.80, tickets spread around it (sd 0.20), a true effect
# with window-to-window spread 0.04, and repeat runs agreeing with the first run 82% of the time (the pilot measured 22 of
# 24). Power is the share of 2,000 simulations where the two-sided t test of window means rejects at 5%. Seed 11.
# Output: power-sim.txt (windows, runs, power at 8, 10, 12 and 14 points).
import random, statistics, math
rng=random.Random(11)
T={9:2.262,15:2.131,19:2.093,25:2.060,29:2.045}
def sim(effect,W,R,K,agree=0.82,wsd=0.04,nsim=2000):
    hit=0
    for _ in range(nsim):
        wm=[]
        for w in range(W):
            eff=effect+rng.gauss(0,wsd); wbase=rng.uniform(.35,.8); d=[]
            for k in range(K):
                p=min(.97,max(.03,wbase+rng.gauss(0,.2))); q=min(.99,max(.01,p+eff))
                a0=rng.random()<q; b0=rng.random()<p
                for r in range(R):
                    a=a0 if (r==0 or rng.random()<agree) else (rng.random()<q)
                    b=b0 if (r==0 or rng.random()<agree) else (rng.random()<p)
                    d.append(a-b)
            wm.append(statistics.mean(d))
        m=statistics.mean(wm); s=statistics.stdev(wm)
        hit+= abs(m)/(s/math.sqrt(W))>T[W-1]
    return round(hit/nsim,2)
for W,R in [(10,2),(20,1),(26,1),(30,1)]:
    print(W,R,[sim(e,W,R,12) for e in (0.08,0.10,0.12,0.14)])
