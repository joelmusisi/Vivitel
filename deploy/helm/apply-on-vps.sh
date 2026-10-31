#!/usr/bin/env bash
# Replaced by a staged, reversible rollout (the old one-shot install used placeholder
# secrets and an empty data dir). From Windows, in D:\Projects\Vivitel:
#   .\deploy-vps-k8s-helm.ps1 -Action prepare    # k3s + ingress + chart at 0 replicas (no downtime)
#   .\deploy-vps-k8s-helm.ps1 -Action build      # build image on the VPS, import into k3s
#   .\deploy-vps-k8s-helm.ps1 -Action cutover    # stop systemd, back up DB, pods up, Caddy -> ingress
#   .\deploy-vps-k8s-helm.ps1 -Action rollback   # back to vivi-telematic.service
# On the VPS the same steps are prepare-on-vps.sh / build-image-on-vps.sh / cutover-on-vps.sh / rollback-on-vps.sh.
echo "Use prepare-on-vps.sh, build-image-on-vps.sh, cutover-on-vps.sh (see comments in $0)." >&2
exit 1
