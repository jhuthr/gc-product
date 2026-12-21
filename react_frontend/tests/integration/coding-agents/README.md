# Stand-in coding agents

`sandbox.agents.spec.ts` signs agents in without any provider: in the local
machine it uses, each agent's command is one of these scripts, which run the
daemon tests' fake agent (`apps/sandbox/image/gcd/tests/fake_acp_agent.py`).
Start the machine with this directory first on its `PATH`:

```bash
docker run -d --name gc-machine --privileged -p 127.0.0.1:7780:7780 \
  -v "$PWD/react_frontend/tests/integration/coding-agents:/fakes:ro" \
  -e PATH=/fakes:/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  gc-sandbox-base:dev
```
