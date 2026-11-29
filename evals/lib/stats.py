"""scipy if present, else exact one-sided Fisher and asymptotic Mann-Whitney U (tie-corrected, continuity-corrected, like scipy's default for n>8)."""
import math
try:
    from scipy.stats import fisher_exact as _fe, mannwhitneyu as _mw
except Exception:
    _fe=_mw=None
def fisher_less(t):
    """one-sided p that the odds ratio of [[a,b],[c,d]] is < 1 (scipy fisher_exact alternative='less')."""
    if _fe: return _fe(t,alternative='less')[1]
    (a,b),(c,d)=t; r1,c1,n=a+b,a+c,a+b+c+d
    lc=lambda n,k: math.lgamma(n+1)-math.lgamma(k+1)-math.lgamma(n-k+1)
    den=lc(n,c1); lo=max(0,c1-(n-r1))
    return min(1.0,sum(math.exp(lc(r1,x)+lc(n-r1,c1-x)-den) for x in range(lo,a+1)))
class _R:
    def __init__(s,p): s.pvalue=p
def mannwhitneyu(x,y,alternative='less'):
    if _mw: return _mw(x,y,alternative=alternative)
    n1,n2=len(x),len(y); allv=sorted([(v,0) for v in x]+[(v,1) for v in y]); ranks=[0.0]*len(allv); i=0; tie=0.0
    while i<len(allv):
        j=i
        while j+1<len(allv) and allv[j+1][0]==allv[i][0]: j+=1
        for k in range(i,j+1): ranks[k]=(i+j)/2+1
        t=j-i+1; tie+=t**3-t; i=j+1
    r1=sum(r for r,(v,g) in zip(ranks,allv) if g==0); u=r1-n1*(n1+1)/2; mu=n1*n2/2; n=n1+n2
    sd=math.sqrt(n1*n2/12*((n+1)-tie/(n*(n-1)))) if n>1 else 0
    if sd==0: return _R(1.0)
    if alternative=='less': z=(u-mu+0.5)/sd; p=0.5*math.erfc(-z/math.sqrt(2))
    elif alternative=='greater': z=(u-mu-0.5)/sd; p=0.5*math.erfc(z/math.sqrt(2))
    else: z=(abs(u-mu)-0.5)/sd; p=min(1.0,math.erfc(z/math.sqrt(2)))
    return _R(p)
