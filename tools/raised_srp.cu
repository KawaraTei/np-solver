// One block is a single public history. A player's seven rows are
// check/bet, fold/call/raise, fold/call vs raise. A stack-capped opening
// bet removes the third action and the last decision, never a legal raise.
constexpr int W = NP_RANGE_WIDTH;
static_assert(W % 32 == 0 && W <= 1024, "One complete block of warps per public history");
constexpr int N = 1176;
constexpr int D = 49 * 48;
constexpr int K = 5;
struct Round {
    float paid, bet, raise, p0, p1, p2; // cumulative matched bb and net pots
    int canRaise, first, count;
};

struct Mix {
    float a, b, c;
};
__device__ Mix strategy(const float* state, int n, int row, int actions, int step) {
    int r = row + (step <= 0 ? 7 : 0);
    float a = fmaxf(0.f, state[r*n]), b = fmaxf(0.f, state[(r+1)*n]);
    float c = actions == 3 ? fmaxf(0.f, state[(r+2)*n]) : 0;
    if (a+b+c == 0 && step <= 0) {
        a = fmaxf(0.f, state[row*n]);
        b = fmaxf(0.f, state[(row+1)*n]);
        c = actions == 3 ? fmaxf(0.f, state[(row+2)*n]) : 0;
    }
    float z = a+b+c;
    if (z == 0) return actions == 3 ? Mix{1.f/3,1.f/3,1.f/3} : Mix{.5f,.5f,0};
    return {a/z,b/z,c/z};
}

__device__ float decision(float* state, int n, int row, int count, int step, float disc,
                           float reach, Mix p, float a, float b, float c = 0) {
    if (step < 0) return count == 3 ? fmaxf(fmaxf(a,b),c) : fmaxf(a,b);
    float v = a*p.a + b*p.b + c*p.c;
    if (step > 0) {
        float values[] = {a,b,c}, mix[] = {p.a,p.b,p.c};
        #pragma unroll
        for (int i=0;i<3;i++) if (i<count) {
            int ix = (row+i)*n;
            state[ix+7*n] += (float)step*step*reach*mix[i];
            float delta = values[i]-v;
            // Ignore roundoff on exact ties (FP32).
            float r = state[ix] + (fabsf(delta) <= 2.e-7f*fmaxf(1.f,fabsf(v)) ? 0 : delta);
            state[ix] = r * (r > 0 ? disc : .5f);
        }
    }
    return v;
}

// Opponent reach for check, bet, bet/call vs raise, call and raise vs bet.
// For an IP hero the opponent first has to check to face a bet.
__device__ void channels(float (&z)[K], const float* op, int m, float reach, int hero, Round g, int step) {
    Mix open = strategy(op,m,0,2,step);
    Mix response = strategy(op,m,2,2+g.canRaise,step);
    z[0] = reach*open.a;
    z[1] = reach*open.b;
    z[2] = g.canRaise ? z[1]*strategy(op,m,5,2,step).b : 0;
    float faced = hero ? z[0] : reach;
    z[3] = faced*response.b;
    z[4] = faced*response.c;
}

__device__ float showdown(float m, float diff, float p, float cost) {
    return .5f*p*(m+fminf(m,fmaxf(-m,diff))) - cost*m;
}

// Values in path order XX, XBC, XBR-C, BC, BR-C. All opponent reach
// is already included in each child. Hero reach is used only in averaging.
__device__ float backup(float* state, int n, int hero, Round g, int step, float disc,
                         float own, float (&m)[K], float cc, float vc, float vr, float bc, float br,
                         float* usage) {
    Mix open = {}, reply = {}, reraised = {};
    if (step >= 0) {
        open = strategy(state,n,0,2,step);
        reply = strategy(state,n,2,2+g.canRaise,step);
        if (g.canRaise) reraised = strategy(state,n,5,2,step);
    }
    float bet = fmaxf(0.f,m[0] + (hero ? 0.f : m[1])-m[3]-m[4])*(g.p0-g.paid)+bc;
    if (g.canRaise) {
        bet += decision(state,n,5,2,step,disc,own*open.b,reraised,-g.bet*m[4],br);
        vr += fmaxf(0.f,m[1]-m[2])*(g.p1-g.bet);
    }
    float reach = own*(hero ? 1.f : open.a);
    if (step == 0 && g.canRaise) {
        atomicAdd(usage,reach*m[1]);
        atomicAdd(usage+1,reach*m[1]*reply.c);
    }
    float face = decision(state,n,2,2+g.canRaise,step,disc,reach,
                          reply,-g.paid*m[1],vc,vr);
    float start = decision(state,n,0,2,step,disc,own,open,cc+(hero ? 0.f : face),bet);
    return start + (hero ? face : 0.f);
}

// Sum exactly 44 ordered rivers per compatible pair at a fixed turn.
// -127 denotes card removal, disjoint from the [-44,44] payoff domain.
extern "C" __global__ void scores(const int* rank, const short* opp, const unsigned char* legal,
                                   signed char* out, int m) {
    int i = blockIdx.x*blockDim.x+threadIdx.x, j = blockIdx.y, t = blockIdx.z;
    if (i>=N) return;
    int count=0, score=0, o=opp[j];
    if (legal[j*N+i]) {
        #pragma unroll 4
        for (int d=0;d<48;d++) {
            int base = (t*48+d)*N;
            int a=rank[base+i], b=rank[base+o];
            if (a>=0 && b>=0) {count++; score += (a>b)-(a<b);}
        }
    }
    out[(t*m+j)*N+i] = count==44 ? score : -127;
}

// Spread each seat's own realization probabilities over the five possible
// ways to reach a river. A turn jam has no subsequent decision.
extern "C" __global__ void reach(const Round* graph, const float* fromFlop, const float* policy,
                                float* out, int seat, int n, int step) {
    int h=threadIdx.x, t=blockIdx.x%49, f=blockIdx.x/49;
    if (h>=n) return;
    Round g=graph[f];
    const float* s = policy+blockIdx.x*14*n+h;
    Mix o = strategy(s,n,0,2,step), r = strategy(s,n,2,2+g.canRaise,step);
    float q = strategy(s,n,5,2,step).b;
    float w = fromFlop[f*n+h];
    float* p = out + (g.first*49+t)*n+h;
    int stride=49*n;
    p[0] = w*o.a;
    if (g.count == 1) return; // The check-through is the only river history.
    p[stride] = w*(seat ? o.b : o.a*r.b);
    if (g.count == 5) {
        p[2*stride] = w*(seat ? o.b*q : o.a*r.c);
        p[3*stride] = w*(seat ? r.b : o.b);
        p[4*stride] = w*(seat ? r.c : o.b*q);
    } else p[2*stride] = w*(seat ? r.b : o.b);
}

// Compute all five showdown sums in linear work plus the opponents
// containing either hero card. Positions lo/hi are in sorted rank order,
// whereas strategies and the (static) list of conflicts use combo order.
extern "C" __global__ void river(const Round* graph, const int* ranks, const short* hand,
             const short* opp, const short* order, const ushort2* bounds, const short* conflicts,
             const float* own, const float* other, float* ours, const float* theirs, float* out,
             int hero, int n, int m, int step, float disc, float* usage) {
    __shared__ float weights[K][W], prefix[K][W+1], parts[K][W/32];
    __shared__ int rank[W];
    int h = threadIdx.x, lane=h%32, warp=h/32, b=blockIdx.x, run=b%D;
    Round g = graph[b/D];
    int t=b/48;
    int key = h<m ? ranks[run*N+opp[h]] : -1;
    rank[h] = key;
    float z[K] = {};
    if (key>=0) channels(z,theirs+b*14*m+h,m,other[t*m+h],hero,g,step);
    #pragma unroll
    for (int k=0;k<K;k++) weights[k][h] = z[k];
    __syncthreads();
    int p = h<m ? order[run*m+h] : h;
    #pragma unroll
    for (int k=0;k<K;k++) {
        float a=weights[k][p];
        #pragma unroll
        for(int l=1;l<32;l*=2) {
            float otherVal=__shfl_up_sync(0xffffffff,a,l);
            if(lane>=l) a+=otherVal;
        }
        z[k]=a;
        if(lane==31) parts[k][warp]=a;
    }
    __syncthreads();
    if(warp<K) {
        float a=lane<blockDim.x/32 ? parts[warp][lane] : 0.f;
        #pragma unroll
        for(int l=1;l<32;l*=2) {
            float otherVal=__shfl_up_sync(0xffffffff,a,l);
            if(lane>=l) a+=otherVal;
        }
        if(lane<blockDim.x/32) parts[warp][lane]=a;
        if(lane==0) prefix[warp][0]=0;
    }
    __syncthreads();
    #pragma unroll
    for (int k=0;k<K;k++) prefix[k][h+1] = z[k] + (warp ? parts[k][warp-1] : 0.f);
    __syncthreads();
    // During best response price all 1176 hero hands, keeping the
    // opponent and all history buffers on their trained support.
    for (int i=h;i<n;i+=blockDim.x) {
        int id=hand[i], value=ranks[run*N+id];
        if (value<0) {out[b*n+i]=0; continue;}
        ushort2 br=bounds[run*N+id];
        float mass[K], delta[K];
        #pragma unroll
        for(int k=0;k<K;k++) {
            mass[k]=prefix[k][blockDim.x];
            delta[k]=prefix[k][br.x]+(prefix[k][br.y]-mass[k]);
        }
        for(int u=id; ;u+=N) {
            int j=conflicts[u];
            if (j<0) break;
            float sign=(value>rank[j])-(value<rank[j]);
            #pragma unroll
            for(int k=0;k<K;k++) {
                float w=weights[k][j];
                mass[k]-=w;
                delta[k]-=w*sign;
            }
        }
        #pragma unroll
        for(int k=0;k<K;k++) mass[k]=fmaxf(0.f,mass[k]);
        float cc=showdown(mass[0],delta[0],g.p0,g.paid);
        float vc=showdown(mass[1],delta[1],g.p1,g.bet);
        float vr=showdown(mass[2],delta[2],g.p2,g.raise);
        float bc=showdown(mass[3],delta[3],g.p1,g.bet);
        float rc=showdown(mass[4],delta[4],g.p2,g.raise);
        out[b*n+i]=backup(step<0 ? nullptr : ours+b*14*n+i,n,hero,g,step,disc,
                          step<0 ? 0.f : own[t*n+i],mass,cc,vc,vr,bc,rc,usage+2*b);
    }
}

__device__ float continuation(const float* river, int path, int t, int n, int i) {
    const float* p = river + ((path*49+t)*48)*n+i;
    float sum = 0;
    #pragma unroll 4
    for (int j=0;j<48;j++) sum+=p[j*n];
    return sum/44.f;
}

// Three river counts: 5 if nothing is capped, 3 after a turn raise
// all-in, 1 if the first bet is all-in. Integrate the last card for
// terminal calls. Channels 1/3 are calls when a raise is impossible.
extern "C" __global__ void turn(const Round* graph, const signed char* scores, const short* hand,
            const float* own, const float* other, float* ours, const float* theirs,
            const float* river, float* out, int hero, int n, int m, int step, float disc, float* usage) {
    __shared__ float weights[K][W];
    int h=threadIdx.x, b=blockIdx.x, f=b/49, t=b%49;
    Round g=graph[f];
    if(h<m) {
        float z[K];
        channels(z,theirs+b*14*m+h,m,other[f*m+h],hero,g,step);
        #pragma unroll
        for(int k=0;k<K;k++) weights[k][h]=z[k];
    }
    __syncthreads();
    for (int i=h;i<n;i+=blockDim.x) {
        float mass[K]={}, x=0, y=0;
        int id=hand[i];
        for (int j=0;j<m;j++) {
            int score=scores[(t*m+j)*N+id];
            if(score==-127) continue;
            #pragma unroll
            for(int k=0;k<K;k++) mass[k]+=weights[k][j];
            if(g.count==3) {
                x+=score*weights[2][j];
                y+=score*weights[4][j];
            } else if(g.count==1) {
                x+=score*weights[1][j];
                y+=score*weights[3][j];
            }
        }
        int r=g.first;
        float cc=continuation(river,r,t,n,i);
        if(g.count==1) {
            float vc=showdown(mass[1],x/44,g.p1,g.bet);
            float bc=showdown(mass[3],y/44,g.p1,g.bet);
            out[b*n+i]=backup(step<0 ? nullptr : ours+b*14*n+i,n,hero,g,step,disc,
                        step<0 ? 0.f : own[f*n+i],mass,cc,vc,0.f,bc,0.f,usage+2*b);
            continue;
        }
        float xc=continuation(river,r+1,t,n,i);
        float bc=continuation(river,r+g.count/2+1,t,n,i);
        // A continued history is ordered by the first bettor. At an
        // all-in the channels already distinguish the two hero roles.
        float vr=g.count==5 ? continuation(river,r+(hero ? 4 : 2),t,n,i) : showdown(mass[2],x/44,g.p2,g.raise);
        float br=g.count==5 ? continuation(river,r+(hero ? 2 : 4),t,n,i) : showdown(mass[4],y/44,g.p2,g.raise);
        out[b*n+i]=backup(step<0 ? nullptr : ours+b*14*n+i,n,hero,g,step,disc,
                    step<0 ? 0.f : own[f*n+i],mass,cc,hero ? bc : xc,vr,
                    hero ? xc : bc,br,usage+2*b);
    }
}
