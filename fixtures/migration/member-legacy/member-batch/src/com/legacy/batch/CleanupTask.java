package com.legacy.batch;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import com.legacy.member.dao.MemberMapper;

@Component
public class CleanupTask {
    @Autowired
    private MemberMapper memberMapper;

    @Scheduled(cron = "0 0 2 * * *")
    public void purgeArchive() {
        memberMapper.purgeDeleted("T1");
    }
}
