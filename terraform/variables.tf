variable "environment" {
  description = "Deployment environment (selects naming, sizing and retention)."
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be \"staging\" or \"production\"."
  }
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "pulseops"
}

variable "instance_type" {
  description = "t3.micro / t2.micro are Free Tier eligible."
  type        = string
  default     = "t3.micro"
}

variable "app_port" {
  type    = number
  default = 8080
}

variable "allowed_ingress_cidrs" {
  description = "CIDRs allowed to reach the app port. Narrow this in production."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention. Must be a value CloudWatch accepts (e.g. 7, 14, 30, 90)."
  type        = number
  default     = 14
}

variable "image_tag" {
  description = "Image tag the instance tries to run at first boot. CI/CD deploys later tags via SSM."
  type        = string
  default     = "bootstrap"
}

variable "ecr_force_delete" {
  description = "Allow `terraform destroy` to delete a non-empty ECR repository (useful for staging)."
  type        = bool
  default     = false
}
