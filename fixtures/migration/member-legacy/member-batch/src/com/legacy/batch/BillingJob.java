package com.legacy.batch;

import org.quartz.Job;
import org.quartz.JobExecutionContext;
import com.company.pay.PaymentGatewayClient;

/** 정기결제 배치 — 매일 01시. 중복 실행 시 이중 결제 위험 */
public class BillingJob implements Job {
    private PaymentGatewayClient paymentClient;
    public void execute(JobExecutionContext ctx) {
        paymentClient.charge("monthly");
    }
}
