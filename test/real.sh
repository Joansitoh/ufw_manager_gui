#!/usr/bin/env bash
# Runs real.test.ts against a real UFW. It changes the firewall and the SSH access of the machine
# it runs on: only for throwaway ones, such as CI runners. The test lives in its own network, since
# UFW never filters traffic from a machine to itself.
set -euo pipefail
[ "${CI:-}" = true ] || { echo 'Only for CI.'; exit 1; }

sudo apt-get update -q
sudo apt-get install -y -q ufw openssh-server
key=$(mktemp -d)/id
ssh-keygen -q -t ed25519 -N '' -f "$key"
mkdir -p ~/.ssh
chmod 700 ~/.ssh
cat "$key.pub" >>~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
sudo systemctl start ssh

sudo ip netns add client
sudo ip link add ufwm0 type veth peer name ufwm1 netns client
sudo ip addr add 10.77.0.1/24 dev ufwm0
sudo ip link set ufwm0 up
sudo ip -n client addr add 10.77.0.2/24 dev ufwm1
sudo ip -n client link set ufwm1 up

for port in 8080 8081; do python3 -m http.server "$port" >/dev/null 2>&1 & done
trap 'kill $(jobs -p)' EXIT

sudo ip netns exec client sudo -u "$USER" env "PATH=$PATH" CI=true REAL_HOST=10.77.0.1 REAL_KEY="$key" \
  npx vitest run test/real.test.ts
