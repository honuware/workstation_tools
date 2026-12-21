# Cloud slots

Work-item slots on AWS EC2 spot instances, beside the slots on this machine (agentic plan, D9.2 and D9.3,
Phase 12.2 and 12.3; OQ-44, decided 12/21/2026: a cap of 200 USD to 1/3/2027).

They run in **their own AWS account**, never the production one (`knottyyoga-deploy`). The kernel reaches
them through the AWS CLI profile `wst-cloud` and AWS Systems Manager, with no inbound ports.

- `wst-cloud-policy.json`: the only permissions the `wst-cloud` user gets. EC2 and Systems Manager in
  us-west-2 (us-east-1 for the price list), and the one instance role, named `wst-...`, that the slots run
  under. Nothing else in the account, and no other account.

Mason's set-up steps are in the agentic plan doc, Phase 12, *Your steps for the cloud slots*.
