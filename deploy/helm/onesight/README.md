# Chart of onesight

onesight for several people, with accounts, in Kubernetes: one pod, a volume with the designs and the accounts, and an ingress if you want it.
The image has Chromium, for the screenshots and the accessibility check.

## Install

```sh
helm install onesight oci://ghcr.io/jgermade/charts/onesight --namespace onesight --create-namespace \
  --set domain=design.example.com \
  --set ingress.enabled=true --set ingress.className=nginx --set ingress.tlsSecret=design-example-com-tls
```

`setup.sh install --method helm` asks for the same and does it. Then, the code to make the first account, which lasts an hour:

```sh
kubectl logs -n onesight deploy/onesight
```

Deleting the pod gives another one. There, onesight also asks for a mail server, which sends the codes to enter.

## What to know

- **The address** has to be HTTPS, and `domain` is the only one that it answers to. TLS is of the ingress or of what is before the cluster.
  Without the ingress of the chart, send the requests to the service with the same `Host`.
- **With cert-manager**, set `ingress.annotations."cert-manager\.io/cluster-issuer"` and any name in `ingress.tlsSecret`.
- **With the ingress of nginx**, set `nginx.ingress.kubernetes.io/proxy-body-size: 32m`, or it refuses the images of more than 1 MB.
- **There is one pod**, and an update stops it for some seconds: two would write in the same files.
- **Uninstalling keeps the volume.** Installing again with the same name and namespace finds it. To delete the designs too:
  `kubectl delete pvc -n onesight onesight`.
- **Your designs** go in with a volume of yours (`persistence.existingClaim`), or with a copy:
  `tar c -C ~/designs . | kubectl exec -i -n onesight deploy/onesight -- tar x -C /designs`.
- **Copies of the volume** are yours to make: it has the designs, and the accounts with the password of the mail server.
- It runs without root, without writing outside its volume and `/tmp`, and without access to the cluster.

Each release signs the chart, and it runs the image of that release by its digest:

```sh
cosign verify ghcr.io/jgermade/charts/onesight@sha256:<digest of CHART.txt> \
  --certificate-identity-regexp '^https://github\.com/jgermade/onesight/\.github/workflows/release\.yml@refs/(heads/main|tags/v.*)$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

[`values.yaml`](values.yaml) has every value, with what it is for.
