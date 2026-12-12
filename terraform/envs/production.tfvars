environment        = "production"
instance_type      = "t3.small"
log_retention_days = 30
ecr_force_delete   = false
# Restrict to your load balancer / office CIDR in a real production setup.
allowed_ingress_cidrs = ["0.0.0.0/0"]
